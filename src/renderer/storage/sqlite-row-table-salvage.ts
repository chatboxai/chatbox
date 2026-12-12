import type { SQLiteDBConnection } from '@capacitor-community/sqlite'

export const SESSION_ROW_SALVAGE_TABLES = [
  'session_threads',
  'session_messages',
  'session_threads_staging',
  'session_messages_staging',
] as const

const PROBE_BATCH_SIZE = 200
const LOST_SESSION_SAMPLE_SIZE = 20

type SalvageDatabase = Pick<SQLiteDBConnection, 'query' | 'executeSet'>

interface IndexedKey {
  rowid_value: number
  session_id: string | null
}

interface SchemaEntry {
  type: 'table' | 'index' | 'trigger'
  name: string
  sql: string
}

export interface SalvagedRowTable {
  table: string
  quarantineTable: string
  indexedRows: number
  salvagedRows: number
  lostSessionCount: number
  lostSessionIdsSample: string[]
}

export interface SalvageOptions {
  maxBatchBytes: number
  now?: () => number
}

export function errorMessageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  return typeof error === 'string' ? error : String(error)
}

export function extractSqliteErrorCode(message: string): number | null {
  const match = /\b(?:rc|code)\s*[:=]\s*(\d+)\b/i.exec(message)
  return match ? Number(match[1]) : null
}

export function isSqliteCorruptionError(error: unknown): boolean {
  const message = errorMessageOf(error)
  if (/\b(?:database disk image is malformed|SQLITE_CORRUPT)\b/i.test(message)) return true
  return extractSqliteErrorCode(message) === 11
}

function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

async function isTableIntact(database: SalvageDatabase, table: string): Promise<boolean> {
  try {
    const result = await database.query(`PRAGMA quick_check(${quoteIdentifier(table)})`)
    return (result.values ?? []).every((row: Record<string, unknown>) => Object.values(row)[0] === 'ok')
  } catch (error) {
    if (isSqliteCorruptionError(error)) return false
    throw error
  }
}

async function readIndexedKeys(database: SalvageDatabase, table: string): Promise<IndexedKey[]> {
  const indexes = ((await database.query(`PRAGMA index_list(${quoteIdentifier(table)})`)).values ?? []) as Array<{
    name: string
    origin: string
    partial: number
  }>
  const candidates = indexes
    .filter((index) => Number(index.partial) === 0)
    .sort((left, right) => Number(right.origin === 'pk') - Number(left.origin === 'pk'))
  let lastError: unknown = new Error(`No full index is available to enumerate ${table}`)
  for (const index of candidates) {
    try {
      const result = await database.query(
        `SELECT rowid AS rowid_value, session_id FROM ${quoteIdentifier(table)} INDEXED BY ${quoteIdentifier(index.name)}`
      )
      return ((result.values ?? []) as IndexedKey[]).sort((left, right) => left.rowid_value - right.rowid_value)
    } catch (error) {
      if (!isSqliteCorruptionError(error)) throw error
      lastError = error
    }
  }
  throw lastError
}

async function readTableColumns(database: SalvageDatabase, table: string): Promise<string[]> {
  const result = await database.query(`PRAGMA table_info(${quoteIdentifier(table)})`)
  return ((result.values ?? []) as Array<{ name: string }>).map((column) => column.name)
}

async function findReadableRowids(
  database: SalvageDatabase,
  table: string,
  columns: readonly string[],
  rowids: readonly number[]
): Promise<Set<number>> {
  const readable = new Set<number>()
  const loadEveryColumn = columns.map((column) => `length(CAST(${quoteIdentifier(column)} AS BLOB))`).join(' + ')
  const probe = async (batch: readonly number[]): Promise<void> => {
    try {
      const result = await database.query(
        `SELECT rowid AS rowid_value FROM ${quoteIdentifier(table)} WHERE rowid IN (${batch.map(() => '?').join(', ')}) AND (${loadEveryColumn}) IS NOT -1`,
        [...batch]
      )
      for (const row of (result.values ?? []) as Array<{ rowid_value: number }>) readable.add(row.rowid_value)
    } catch (error) {
      if (!isSqliteCorruptionError(error)) throw error
      if (batch.length === 1) return
      const middle = Math.ceil(batch.length / 2)
      await probe(batch.slice(0, middle))
      await probe(batch.slice(middle))
    }
  }
  for (let offset = 0; offset < rowids.length; offset += PROBE_BATCH_SIZE) {
    await probe(rowids.slice(offset, offset + PROBE_BATCH_SIZE))
  }
  return readable
}

function readableRuns(
  keys: readonly IndexedKey[],
  readable: ReadonlySet<number>
): Array<{ first: number; count: number }> {
  const runs: Array<{ first: number; count: number }> = []
  let current: { first: number; count: number } | null = null
  for (const { rowid_value: rowid } of keys) {
    if (!readable.has(rowid)) {
      current = null
      continue
    }
    if (current) current.count += 1
    else {
      current = { first: rowid, count: 1 }
      runs.push(current)
    }
  }
  return runs
}

async function rebuildTable(
  database: SalvageDatabase,
  table: string,
  options: SalvageOptions
): Promise<SalvagedRowTable> {
  const schema = ((
    await database.query(
      "SELECT type, name, sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('table', 'index', 'trigger') AND sql IS NOT NULL",
      [table]
    )
  ).values ?? []) as SchemaEntry[]
  const tableSchema = schema.find((entry) => entry.type === 'table' && entry.name === table)
  if (!tableSchema) throw new Error(`Schema for ${table} is missing`)
  const dependents = schema.filter((entry) => entry.type !== 'table')
  const columns = await readTableColumns(database, table)
  const keys = await readIndexedKeys(database, table)
  const readable = await findReadableRowids(
    database,
    table,
    columns,
    keys.map((key) => key.rowid_value)
  )
  const quarantineTable = `${table}_corrupt_${(options.now ?? Date.now)()}`
  const columnList = ['rowid', ...columns].map((column) => (column === 'rowid' ? column : quoteIdentifier(column)))
  const statements = [
    { statement: `ALTER TABLE ${quoteIdentifier(table)} RENAME TO ${quoteIdentifier(quarantineTable)}`, values: [] },
    ...dependents.map((entry) => ({
      statement: `DROP ${entry.type.toUpperCase()} IF EXISTS ${quoteIdentifier(entry.name)}`,
      values: [],
    })),
    { statement: tableSchema.sql, values: [] },
    ...readableRuns(keys, readable).map(({ first, count }) => ({
      statement: `INSERT INTO ${quoteIdentifier(table)} (${columnList.join(', ')}) SELECT ${columnList.join(', ')} FROM ${quoteIdentifier(quarantineTable)} WHERE rowid >= ? ORDER BY rowid LIMIT ?`,
      values: [first, count],
    })),
    ...dependents
      .sort((left, right) => Number(left.type === 'trigger') - Number(right.type === 'trigger'))
      .map((entry) => ({ statement: entry.sql, values: [] })),
  ]
  if (new TextEncoder().encode(JSON.stringify(statements)).byteLength > options.maxBatchBytes) {
    throw new Error(`Rebuilding ${table} exceeds the native bridge budget`)
  }
  await database.executeSet(statements, true)

  const lostSessionIds = [
    ...new Set(
      keys
        .filter((key) => !readable.has(key.rowid_value) && key.session_id !== null)
        .map((key) => String(key.session_id))
    ),
  ]
  return {
    table,
    quarantineTable,
    indexedRows: keys.length,
    salvagedRows: readable.size,
    lostSessionCount: lostSessionIds.length,
    lostSessionIdsSample: lostSessionIds.slice(0, LOST_SESSION_SAMPLE_SIZE),
  }
}

export async function salvageCorruptRowTables(
  database: SalvageDatabase,
  options: SalvageOptions
): Promise<SalvagedRowTable[]> {
  const rebuilt: SalvagedRowTable[] = []
  for (const table of SESSION_ROW_SALVAGE_TABLES) {
    if (await isTableIntact(database, table)) continue
    rebuilt.push(await rebuildTable(database, table, options))
  }
  return rebuilt
}
