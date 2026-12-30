import type { SQLiteConnection, SQLiteDBConnection } from '@capacitor-community/sqlite'
import { getLogger } from '@/lib/utils'
import { errorMessageOf, extractSqliteErrorCode } from './sqlite-row-table-salvage'

const log = getLogger('sqlite-initialization')
const SQLITE_BUSY = 5
const retryDelays = [100, 300]

function openDiagnostics(error: unknown) {
  const message = errorMessageOf(error)
  const match =
    /stage=(open_v2|key|checkDB) rc=\d+ extended=(\d+) dbBytes=(-?\d+) journal=(true|false) wal=(true|false) shm=(true|false)\b/.exec(
      message
    )
  if (!match) return {}
  return {
    nativeStage: match[1],
    extendedCode: Number(match[2]),
    dbBytes: Number(match[3]),
    journal: match[4] === 'true',
    wal: match[5] === 'true',
    shm: match[6] === 'true',
  }
}

export async function retryBusyInitialization<T>(
  action: () => Promise<T>,
  onFailure?: (error: unknown, code: number | null, attempt: number, retry: boolean) => void
): Promise<T> {
  for (let index = 0; ; index++) {
    try {
      return await action()
    } catch (error) {
      const message = errorMessageOf(error)
      const androidCode = /\(code (\d+)\b/i.exec(message)
      const code = extractSqliteErrorCode(message) ?? (androidCode ? Number(androidCode[1]) : null)
      const retry = code !== null && (code & 0xff) === SQLITE_BUSY && index < retryDelays.length
      onFailure?.(error, code, index + 1, retry)
      if (!retry) throw error
      await new Promise<void>((resolve) => setTimeout(resolve, retryDelays[index]))
    }
  }
}

export function openMobileDatabase(
  sqlite: SQLiteConnection,
  database: string,
  create: () => Promise<SQLiteDBConnection>
): Promise<SQLiteDBConnection> {
  let stage: 'create' | 'open' = 'create'
  return retryBusyInitialization(
    async () => {
      try {
        await sqlite.closeConnection(database, false)
      } catch {}
      stage = 'create'
      const connection = await create()
      stage = 'open'
      await connection.open()
      return connection
    },
    (error, sqliteCode, attempt, retry) => {
      const details = { database, stage, sqliteCode, attempt, ...openDiagnostics(error) }
      if (retry) log.warn('SQLite database busy during initialization', details)
      else log.error('SQLite database initialization failed', details)
    }
  )
}

export async function ensureMobileColumns(
  database: SQLiteDBConnection,
  table: 'session_meta' | 'image_generation',
  definitions: Record<string, string>
): Promise<string[]> {
  async function readColumns() {
    const result = await database.query(`PRAGMA table_info(${table})`)
    return result.values?.map((column) => String(column.name)) ?? []
  }

  let columns = await readColumns()
  for (const [name, definition] of Object.entries(definitions)) {
    const matches = (column: string) => column.toLowerCase() === name
    if (columns.some(matches)) continue
    try {
      await database.execute(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`)
      columns.push(name)
    } catch (error) {
      if (!/duplicate column name:/i.test(String(error))) throw error
      columns = await readColumns()
      if (!columns.some(matches)) throw error
    }
  }
  return columns
}
