import { AsyncLocalStorage } from 'node:async_hooks'
import fs from 'node:fs'
import path from 'node:path'
import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { buildFtsMatchQuery, FTS_TOKENIZER_VERSION, formatFtsTokens } from '@chatbox/core/search/search-terms'
import type { Client } from '@libsql/client'
import { LibSQLVector } from '@mastra/libsql'
import { app } from 'electron'
import { sentry } from '../adapters/sentry'
import { getLogger } from '../util'
import { dropUnusedVectorIndexes, getLibSqlVectorClient } from '../vector-table'

const log = getLogger('knowledge-base:db')
const KB_VECTOR_TABLE_NAME_RE = /^kb_\d+(?:_g\d+)?$/
const KB_VECTOR_DIM_RE = /F32_BLOB\s*\(\s*(\d+)\s*\)/i
const FTS_REBUILD_BATCH_SIZE = 500

// Do not use `${userData}/databases`: Chromium/Electron profile storage may
// unlink files in that directory. Keep app-owned sqlite files in our own folder.
const userDataPath = app.getPath('userData')
const appDatabaseDir = path.join(userDataPath, 'chatbox-databases')
const dbPath = path.join(appDatabaseDir, 'chatbox_kb.db')

// Ensure database directory exists
const dbDir = path.dirname(dbPath)
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true })
}

// Polyfill for mastra
if (typeof global.crypto === 'undefined' || !('subtle' in global.crypto)) {
  global.crypto = require('node:crypto')
}

export interface KbBlockRecord {
  id: number
  kbId: number
  fileId: number
  blockIndex: number
  sectionPath?: string
  pageStart?: number
  pageEnd?: number
  text: string
}

export interface KbBlockInput {
  blockIndex: number
  sectionPath?: string
  pageStart?: number
  pageEnd?: number
  text: string
}

export interface KbFileOutlineSection {
  sectionPath: string
  startBlock: number
  endBlock: number
  pageStart?: number
  pageEnd?: number
}

export interface KbFileOutline {
  kbId: number
  fileId: number
  filename: string
  totalBlocks: number
  sections: KbFileOutlineSection[]
}

export interface KbFtsHit {
  blockId: number
  kbId: number
  fileId: number
  blockIndex: number
  bm25Score: number
}

let db: Client
let vectorStore: LibSQLVector
let fts5Available = false
let legacyBackfillPromise: Promise<{ backfilledFiles: number; removedOrphanBlocks: number }> | null = null
const writeTransactionScope = new AsyncLocalStorage<boolean>()
let writeTransactionQueue: Promise<void> = Promise.resolve()

export async function runSerializedWrite<T>(operation: () => Promise<T>): Promise<T> {
  if (writeTransactionScope.getStore()) {
    return operation()
  }
  const previous = writeTransactionQueue
  let release!: () => void
  writeTransactionQueue = new Promise<void>((resolve) => {
    release = resolve
  })
  await previous
  try {
    return await writeTransactionScope.run(true, operation)
  } finally {
    release()
  }
}

export async function executeSerializedWrite(
  sql: string,
  args: Array<string | number | null | bigint | Uint8Array | ArrayBuffer | boolean> = []
) {
  return runSerializedWrite(() => getDatabase().execute({ sql, args }))
}

export function isFts5Available(): boolean {
  return fts5Available
}

export function resolveVectorTableName(kbId: number, storedTable?: unknown): string {
  if (typeof storedTable === 'string' && KB_VECTOR_TABLE_NAME_RE.test(storedTable)) {
    return storedTable
  }
  return `kb_${kbId}`
}

export async function getKnowledgeBaseVectorTable(kbId: number): Promise<string> {
  const rs = await getDatabase().execute({
    sql: 'SELECT vector_table FROM knowledge_base WHERE id = ?',
    args: [kbId],
  })
  return resolveVectorTableName(kbId, rs.rows[0]?.vector_table)
}

export async function dropVectorTable(tableName: string): Promise<void> {
  if (!KB_VECTOR_TABLE_NAME_RE.test(tableName)) {
    throw new Error(`Invalid vector table name: ${tableName}`)
  }
  await runSerializedWrite(async () => {
    await getDatabase().execute(`DROP TABLE IF EXISTS "${tableName}"`)
  })
}

export async function dropAllVectorTablesForKb(kbId: number): Promise<void> {
  const client = getDatabase()
  const activeTable = await getKnowledgeBaseVectorTable(kbId)
  const stagingRows = await client.execute({
    sql: `SELECT name FROM sqlite_master WHERE type = 'table' AND (name = ? OR name GLOB ?)`,
    args: [`kb_${kbId}`, `kb_${kbId}_g*`],
  })
  const tablesToDrop = new Set<string>([activeTable, `kb_${kbId}`])
  for (const row of stagingRows.rows) {
    const name = typeof row.name === 'string' ? row.name : ''
    if (KB_VECTOR_TABLE_NAME_RE.test(name)) {
      tablesToDrop.add(name)
    }
  }
  for (const table of tablesToDrop) {
    await dropVectorTable(table)
  }
}

export async function waitForLegacyBackfill(): Promise<void> {
  if (legacyBackfillPromise) {
    await legacyBackfillPromise.catch(() => {})
  }
}

export async function getVectorTableDimension(tableName: string): Promise<number | null> {
  if (!KB_VECTOR_TABLE_NAME_RE.test(tableName)) {
    return null
  }
  const rs = await getDatabase().execute({
    sql: `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?`,
    args: [tableName],
  })
  const ddl = typeof rs.rows[0]?.sql === 'string' ? rs.rows[0].sql : ''
  const match = ddl.match(KB_VECTOR_DIM_RE)
  if (!match) return null
  const dim = Number(match[1])
  return Number.isInteger(dim) && dim > 0 ? dim : null
}

export async function cleanupOrphanStagingVectorTables(): Promise<number> {
  const client = getDatabase()
  const [tableRows, kbRows] = await Promise.all([
    client.execute({
      sql: `SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB 'kb_*'`,
      args: [],
    }),
    client.execute({
      sql: 'SELECT id, vector_table FROM knowledge_base',
      args: [],
    }),
  ])

  const activeTables = new Set<string>()
  for (const row of kbRows.rows) {
    const kbId = Number(row.id)
    if (Number.isInteger(kbId) && kbId > 0) {
      activeTables.add(resolveVectorTableName(kbId, row.vector_table))
    }
  }

  let dropped = 0
  for (const row of tableRows.rows) {
    const name = typeof row.name === 'string' ? row.name : ''
    if (!KB_VECTOR_TABLE_NAME_RE.test(name) || activeTables.has(name)) {
      continue
    }
    await dropVectorTable(name)
    dropped += 1
    log.info(`[DB] Dropped orphaned vector table: ${name}`)
  }
  return dropped
}

async function initDB(db: Client) {
  try {
    await db.batch([
      `CREATE TABLE IF NOT EXISTS knowledge_base (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        embedding_model TEXT NOT NULL,
        rerank_model TEXT,
        vision_model TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )`,
      `CREATE TABLE IF NOT EXISTS kb_file (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kb_id INTEGER NOT NULL,
        filename TEXT NOT NULL,
        filepath TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        file_size INTEGER DEFAULT 0,
        chunk_count INTEGER DEFAULT 0,
        total_chunks INTEGER DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending',
        error TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        processing_started_at DATETIME,
        FOREIGN KEY (kb_id) REFERENCES knowledge_base(id)
      )`,
    ])
    // Add total_chunks column if it doesn't exist (for existing databases)
    await db.batch([`ALTER TABLE kb_file ADD COLUMN total_chunks INTEGER DEFAULT 0`]).catch((error) => {
      if (error instanceof Error && !error.message.includes('duplicate column name')) {
        log.error('[DB] Failed to add total_chunks column', error)
      } else {
        // Ignore error if column already exists
        log.info('[DB] Database initialized (total_chunks column already exists)')
      }
    })

    // Add use_remote_parsing column if it doesn't exist (for remote parsing feature)
    await db.batch([`ALTER TABLE kb_file ADD COLUMN use_remote_parsing INTEGER DEFAULT 0`]).catch((error) => {
      if (error instanceof Error && !error.message.includes('duplicate column name')) {
        log.error('[DB] Failed to add use_remote_parsing column', error)
      }
    })

    // Add parsed_remotely column to track which parsing method was used (for UI display)
    await db.batch([`ALTER TABLE kb_file ADD COLUMN parsed_remotely INTEGER DEFAULT 0`]).catch((error) => {
      if (error instanceof Error && !error.message.includes('duplicate column name')) {
        log.error('[DB] Failed to add parsed_remotely column', error)
      }
    })

    // Add document_parser column to knowledge_base table (JSON format, NULL means use global config)
    await db.batch([`ALTER TABLE knowledge_base ADD COLUMN document_parser TEXT DEFAULT NULL`]).catch((error) => {
      if (error instanceof Error && !error.message.includes('duplicate column name')) {
        log.error('[DB] Failed to add document_parser column', error)
      }
    })

    // Add parser_type column to kb_file table to record which parser was used
    await db.batch([`ALTER TABLE kb_file ADD COLUMN parser_type TEXT DEFAULT 'local'`]).catch((error) => {
      if (error instanceof Error && !error.message.includes('duplicate column name')) {
        log.error('[DB] Failed to add parser_type column', error)
      }
    })

    // Add provider_mode column to knowledge_base table to store user's provider mode selection
    await db.batch([`ALTER TABLE knowledge_base ADD COLUMN provider_mode TEXT DEFAULT NULL`]).catch((error) => {
      if (error instanceof Error && !error.message.includes('duplicate column name')) {
        log.error('[DB] Failed to add provider_mode column', error)
      }
    })

    await db.batch([`ALTER TABLE kb_file ADD COLUMN failed_stage TEXT DEFAULT NULL`]).catch((error) => {
      if (error instanceof Error && !error.message.includes('duplicate column name')) {
        log.error('[DB] Failed to add failed_stage column', error)
      }
    })

    await db.batch([`ALTER TABLE kb_file ADD COLUMN index_version INTEGER DEFAULT 1`]).catch((error) => {
      if (error instanceof Error && !error.message.includes('duplicate column name')) {
        log.error('[DB] Failed to add index_version column', error)
      }
    })

    await db.batch([`ALTER TABLE knowledge_base ADD COLUMN vector_table TEXT DEFAULT NULL`]).catch((error) => {
      if (error instanceof Error && !error.message.includes('duplicate column name')) {
        log.error('[DB] Failed to add vector_table column', error)
      }
    })

    await db.batch([
      `CREATE TABLE IF NOT EXISTS kb_block (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kb_id INTEGER NOT NULL,
        file_id INTEGER NOT NULL,
        block_index INTEGER NOT NULL,
        section_path TEXT,
        page_start INTEGER,
        page_end INTEGER,
        text TEXT NOT NULL,
        UNIQUE (file_id, block_index)
      )`,
      'CREATE INDEX IF NOT EXISTS idx_kb_block_kb_id ON kb_block(kb_id)',
      `CREATE TABLE IF NOT EXISTS kb_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )`,
    ])

    try {
      await db.execute(
        `CREATE VIRTUAL TABLE IF NOT EXISTS kb_block_fts USING fts5(
          body,
          section,
          filename,
          content='',
          contentless_delete=1,
          tokenize='unicode61'
        )`
      )
      fts5Available = true
    } catch (ftsError) {
      fts5Available = false
      log.warn('[DB] FTS5 is unavailable on this runtime; falling back to vector-only search:', ftsError)
    }

    log.info('[DB] Database initialized')
  } catch (error) {
    log.error('[DB] Failed to initialize database:', error)
    throw error
  }
}

export async function initializeDatabase() {
  try {
    vectorStore = new LibSQLVector({
      connectionUrl: `file:${dbPath}`,
    })
    db = getLibSqlVectorClient(vectorStore)
    await db.execute('PRAGMA busy_timeout = 5000')
    await initDB(db)
    await dropUnusedVectorIndexes(db, log)
    await cleanupOrphanStagingVectorTables()

    await cleanupProcessingFiles()
    const backfill = backfillLegacyBlocks()
    legacyBackfillPromise = backfill
    void backfill.catch((error) => {
      log.error('[DB] Background legacy block backfill failed:', error)
    })
  } catch (error) {
    log.error('[DB] Failed to initialize database system:', error)
    sentry.withScope((scope) => {
      scope.setTag('component', 'knowledge-base-db')
      scope.setTag('operation', 'vector_store_initialization')
      scope.setTag('arch', process.arch)
      scope.setExtra('dbPath', dbPath)
      sentry.captureException(error)
    })
    throw error
  }
}

export function getDatabase(): Client {
  if (!db) {
    const error = new Error('Database not initialized')
    log.error('[DB] Database not initialized')
    throw error
  }
  return db
}

export function getVectorStore(): LibSQLVector {
  if (!vectorStore) {
    const error = new Error('Vector store not initialized')
    log.error('[DB] Vector store not initialized')
    throw error
  }
  return vectorStore
}

// Helper function to parse SQLite timestamp correctly
export function parseSQLiteTimestamp(sqliteTimestamp: string): number {
  try {
    // SQLite CURRENT_TIMESTAMP returns UTC time in format: 'YYYY-MM-DD HH:MM:SS'
    // We need to explicitly tell JavaScript this is UTC time
    const utcDate = new Date(`${sqliteTimestamp} UTC`)
    const timestamp = utcDate.getTime()

    if (Number.isNaN(timestamp)) {
      throw new Error(`Invalid timestamp format: ${sqliteTimestamp}`)
    }

    return timestamp
  } catch (error) {
    log.error(`[DB] Failed to parse SQLite timestamp: ${sqliteTimestamp}`, error)
    sentry.withScope((scope) => {
      scope.setTag('component', 'knowledge-base-db')
      scope.setTag('operation', 'timestamp_parsing')
      scope.setExtra('sqliteTimestamp', sqliteTimestamp)
      sentry.captureException(error)
    })
    // Return current timestamp as fallback
    return Date.now()
  }
}

// Transaction wrapper - ensures atomicity of database operations
export async function withTransaction<T>(
  operation: () => Promise<T>,
  options?: { shouldReportError?: (error: unknown) => boolean }
): Promise<T> {
  if (writeTransactionScope.getStore()) {
    return operation()
  }
  return runSerializedWrite(async () => {
    const db = getDatabase()
    const transactionId = Math.random().toString(36).slice(2, 10)
    let began = false

    try {
      log.debug(`[DB] Starting transaction ${transactionId}`)
      await db.execute('BEGIN TRANSACTION')
      began = true
      const result = await operation()
      await db.execute('COMMIT')
      log.debug(`[DB] Transaction ${transactionId} committed successfully`)
      return result
    } catch (error) {
      log.error(`[DB] Transaction ${transactionId} failed:`, error)

      if (began) {
        try {
          await db.execute('ROLLBACK')
          log.debug(`[DB] Transaction ${transactionId} rolled back`)
        } catch (rollbackError) {
          log.error(`[DB] Failed to rollback transaction ${transactionId}:`, rollbackError)
          sentry.withScope((scope) => {
            scope.setTag('component', 'knowledge-base-db')
            scope.setTag('operation', 'transaction_rollback')
            scope.setExtra('transactionId', transactionId)
            sentry.captureException(rollbackError)
          })
        }
      }

      if (options?.shouldReportError?.(error) ?? true) {
        sentry.withScope((scope) => {
          scope.setTag('component', 'knowledge-base-db')
          scope.setTag('operation', 'transaction_failure')
          scope.setExtra('transactionId', transactionId)
          sentry.captureException(error)
        })
      }

      throw error
    }
  })
}

// Cleanup processing files that may have been left from previous session
async function cleanupProcessingFiles() {
  try {
    log.debug('[DB] Cleaning up processing files from previous session...')
    const result = await db.execute({
      sql: 'UPDATE kb_file SET status = ?, processing_started_at = NULL WHERE status = ?',
      args: ['paused', 'processing'],
    })
    const affectedRows = result.rowsAffected || 0
    if (affectedRows > 0) {
      log.debug(`[DB] Set ${affectedRows} interrupted processing files to paused status (manual resume required)`)
    }
  } catch (err) {
    log.error('[DB] Failed to cleanup processing files:', err)
    sentry.withScope((scope) => {
      scope.setTag('component', 'knowledge-base-db')
      scope.setTag('operation', 'cleanup_processing_files')
      sentry.captureException(err)
    })
  }
}

// Check for timed out processing files and mark them as failed
export async function checkProcessingTimeouts() {
  try {
    // Files processing for more than 5 minutes should be marked as failed
    const timeoutMinutes = 5
    const timeoutThreshold = new Date(Date.now() - timeoutMinutes * 60 * 1000).toISOString()

    const db = getDatabase()

    // Find processing files that started before the timeout threshold
    const rs = await db.execute({
      sql: `SELECT id, filename FROM kb_file 
            WHERE status = 'processing' 
            AND processing_started_at IS NOT NULL
            AND datetime(processing_started_at) < datetime(?)`,
      args: [timeoutThreshold],
    })

    if (rs.rows.length > 0) {
      log.debug(`[DB] Found ${rs.rows.length} timed out processing files`)

      for (const file of rs.rows) {
        const updated = await executeSerializedWrite(
          'UPDATE kb_file SET status = ?, error = ?, failed_stage = NULL, processing_started_at = NULL WHERE id = ? AND status = ?',
          ['failed', `Processing timeout after ${timeoutMinutes} minutes`, file.id, 'processing']
        )
        if ((updated.rowsAffected || 0) > 0) {
          log.debug(`[DB] Marked file as failed due to timeout: ${file.filename} (id=${file.id})`)
        }
      }
    }
  } catch (err) {
    log.error('[DB] Failed to check processing timeouts:', err)
  }
}

function mapRowToKbBlock(row: Record<string, unknown>): KbBlockRecord {
  return {
    id: Number(row.id),
    kbId: Number(row.kb_id),
    fileId: Number(row.file_id),
    blockIndex: Number(row.block_index),
    sectionPath: row.section_path ? String(row.section_path) : undefined,
    pageStart: row.page_start !== null && row.page_start !== undefined ? Number(row.page_start) : undefined,
    pageEnd: row.page_end !== null && row.page_end !== undefined ? Number(row.page_end) : undefined,
    text: String(row.text ?? ''),
  }
}

export async function replaceFileBlocks(
  kbId: number,
  fileId: number,
  blocks: KbBlockInput[],
  filename?: string
): Promise<void> {
  const client = getDatabase()
  let resolvedFilename = filename
  if (fts5Available && resolvedFilename === undefined) {
    const fileRow = await client.execute({
      sql: 'SELECT filename FROM kb_file WHERE id = ?',
      args: [fileId],
    })
    resolvedFilename = fileRow.rows[0]?.filename ? String(fileRow.rows[0].filename) : ''
  }

  await withTransaction(async () => {
    if (fts5Available) {
      const existing = await client.execute({
        sql: 'SELECT id FROM kb_block WHERE file_id = ?',
        args: [fileId],
      })
      for (const row of existing.rows) {
        await client.execute({
          sql: 'DELETE FROM kb_block_fts WHERE rowid = ?',
          args: [Number(row.id)],
        })
      }
    }

    await client.execute({
      sql: 'DELETE FROM kb_block WHERE file_id = ?',
      args: [fileId],
    })

    const filenameTokens = fts5Available ? formatFtsTokens(resolvedFilename ?? '') : ''
    for (const block of blocks) {
      const inserted = await client.execute({
        sql: 'INSERT INTO kb_block (kb_id, file_id, block_index, section_path, page_start, page_end, text) VALUES (?, ?, ?, ?, ?, ?, ?)',
        args: [
          kbId,
          fileId,
          block.blockIndex,
          block.sectionPath ?? null,
          block.pageStart ?? null,
          block.pageEnd ?? null,
          block.text,
        ],
      })
      if (fts5Available && inserted.lastInsertRowid !== undefined) {
        await client.execute({
          sql: 'INSERT INTO kb_block_fts (rowid, body, section, filename) VALUES (?, ?, ?, ?)',
          args: [
            Number(inserted.lastInsertRowid),
            formatFtsTokens(block.text),
            formatFtsTokens(block.sectionPath ?? ''),
            filenameTokens,
          ],
        })
      }
    }
  })
}

export async function listFileBlocks(fileId: number): Promise<KbBlockRecord[]> {
  const client = getDatabase()
  const rs = await client.execute({
    sql: 'SELECT id, kb_id, file_id, block_index, section_path, page_start, page_end, text FROM kb_block WHERE file_id = ? ORDER BY block_index ASC',
    args: [fileId],
  })
  return rs.rows.map((row) => mapRowToKbBlock(row as Record<string, unknown>))
}

export async function countFileBlocksMap(fileIds: number[]): Promise<Map<number, number>> {
  const counts = new Map<number, number>()
  const uniqueIds = [...new Set(fileIds.filter((id) => Number.isFinite(id)))]
  if (uniqueIds.length === 0) {
    return counts
  }
  const client = getDatabase()
  const placeholders = uniqueIds.map(() => '?').join(',')
  const rs = await client.execute({
    sql: `SELECT file_id, COUNT(*) AS count FROM kb_block WHERE file_id IN (${placeholders}) GROUP BY file_id`,
    args: uniqueIds,
  })
  for (const row of rs.rows) {
    counts.set(Number(row.file_id), Number(row.count ?? 0))
  }
  return counts
}

export async function getBlocksByFileIndices(
  kbId: number,
  requests: Array<{ fileId: number; chunkIndex: number }>
): Promise<
  Array<{
    id: number
    kbId: number
    fileId: number
    filename: string
    chunkIndex: number
    sectionPath?: string
    pageStart?: number
    pageEnd?: number
    text: string
  }>
> {
  if (requests.length === 0) {
    return []
  }
  const client = getDatabase()
  const valuePlaceholders = requests.map(() => '(?,?)').join(',')
  const args: number[] = [kbId, ...requests.flatMap((item) => [item.fileId, item.chunkIndex])]
  const rs = await client.execute({
    sql: `SELECT b.id, b.kb_id, b.file_id, f.filename, b.block_index, b.section_path, b.page_start, b.page_end, b.text
          FROM kb_block b
          JOIN kb_file f ON b.file_id = f.id
          WHERE b.kb_id = ? AND (b.file_id, b.block_index) IN (${valuePlaceholders})`,
    args,
  })
  const byKey = new Map<
    string,
    {
      id: number
      kbId: number
      fileId: number
      filename: string
      chunkIndex: number
      sectionPath?: string
      pageStart?: number
      pageEnd?: number
      text: string
    }
  >()
  for (const row of rs.rows) {
    const fileId = Number(row.file_id)
    const chunkIndex = Number(row.block_index)
    byKey.set(`${fileId}:${chunkIndex}`, {
      id: Number(row.id),
      kbId: Number(row.kb_id),
      fileId,
      filename: String(row.filename ?? ''),
      chunkIndex,
      sectionPath: row.section_path ? String(row.section_path) : undefined,
      pageStart: row.page_start !== null && row.page_start !== undefined ? Number(row.page_start) : undefined,
      pageEnd: row.page_end !== null && row.page_end !== undefined ? Number(row.page_end) : undefined,
      text: String(row.text ?? ''),
    })
  }
  const ordered: Array<{
    id: number
    kbId: number
    fileId: number
    filename: string
    chunkIndex: number
    sectionPath?: string
    pageStart?: number
    pageEnd?: number
    text: string
  }> = []
  for (const request of requests) {
    const found = byKey.get(`${request.fileId}:${request.chunkIndex}`)
    if (found) {
      ordered.push(found)
    }
  }
  return ordered
}

export async function deleteFileBlocks(fileId: number): Promise<void> {
  await withTransaction(async () => {
    const client = getDatabase()
    if (fts5Available) {
      const existing = await client.execute({
        sql: 'SELECT id FROM kb_block WHERE file_id = ?',
        args: [fileId],
      })
      for (const row of existing.rows) {
        await client.execute({
          sql: 'DELETE FROM kb_block_fts WHERE rowid = ?',
          args: [Number(row.id)],
        })
      }
    }
    await client.execute({
      sql: 'DELETE FROM kb_block WHERE file_id = ?',
      args: [fileId],
    })
  })
}

export async function deleteKbBlocks(kbId: number): Promise<void> {
  await withTransaction(async () => {
    const client = getDatabase()
    if (fts5Available) {
      const existing = await client.execute({
        sql: 'SELECT id FROM kb_block WHERE kb_id = ?',
        args: [kbId],
      })
      for (const row of existing.rows) {
        await client.execute({
          sql: 'DELETE FROM kb_block_fts WHERE rowid = ?',
          args: [Number(row.id)],
        })
      }
    }
    await client.execute({
      sql: 'DELETE FROM kb_block WHERE kb_id = ?',
      args: [kbId],
    })
  })
}

export async function reconcileOrphanBlocks(): Promise<number> {
  return withTransaction(async () => {
    const client = getDatabase()
    if (fts5Available) {
      const orphans = await client.execute({
        sql: 'SELECT id FROM kb_block WHERE file_id NOT IN (SELECT id FROM kb_file)',
        args: [],
      })
      for (const row of orphans.rows) {
        await client.execute({
          sql: 'DELETE FROM kb_block_fts WHERE rowid = ?',
          args: [Number(row.id)],
        })
      }
    }
    const rs = await client.execute({
      sql: 'DELETE FROM kb_block WHERE file_id NOT IN (SELECT id FROM kb_file)',
      args: [],
    })
    return Number(rs.rowsAffected ?? 0)
  })
}

export async function rebuildFtsIndex(): Promise<number> {
  if (!fts5Available) {
    return 0
  }
  return runSerializedWrite(async () => {
    const client = getDatabase()
    await client.execute('DELETE FROM kb_block_fts')
    let lastBlockId = 0
    let rebuiltRows = 0
    for (;;) {
      const batch = await client.execute({
        sql: `SELECT b.id, b.text, b.section_path, f.filename
              FROM kb_block b
              JOIN kb_file f ON b.file_id = f.id
              WHERE b.id > ?
              ORDER BY b.id
              LIMIT ?`,
        args: [lastBlockId, FTS_REBUILD_BATCH_SIZE],
      })
      if (batch.rows.length === 0) {
        break
      }
      await client.execute('BEGIN TRANSACTION')
      try {
        for (const row of batch.rows) {
          await client.execute({
            sql: 'INSERT INTO kb_block_fts (rowid, body, section, filename) VALUES (?, ?, ?, ?)',
            args: [
              Number(row.id),
              formatFtsTokens(String(row.text ?? '')),
              formatFtsTokens(row.section_path ? String(row.section_path) : ''),
              formatFtsTokens(String(row.filename ?? '')),
            ],
          })
        }
        await client.execute('COMMIT')
      } catch (error) {
        await client.execute('ROLLBACK').catch(() => {})
        throw error
      }
      lastBlockId = Number(batch.rows[batch.rows.length - 1].id)
      rebuiltRows += batch.rows.length
      await yieldToEventLoop()
    }
    await client.execute({
      sql: `INSERT INTO kb_meta (key, value) VALUES ('fts_tokenizer_version', ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      args: [FTS_TOKENIZER_VERSION],
    })
    return rebuiltRows
  })
}

export async function ensureFtsIndexConsistent(): Promise<boolean> {
  if (!fts5Available) {
    return false
  }
  return runSerializedWrite(async () => {
    const client = getDatabase()
    const [blockCountRs, ftsCountRs, versionRs] = await Promise.all([
      client.execute(
        `SELECT COUNT(*) AS count
         FROM kb_block b
         JOIN kb_file f ON b.file_id = f.id`
      ),
      client.execute('SELECT COUNT(*) AS count FROM kb_block_fts'),
      client.execute({
        sql: `SELECT value FROM kb_meta WHERE key = 'fts_tokenizer_version'`,
        args: [],
      }),
    ])
    const blockCount = Number(blockCountRs.rows[0]?.count ?? 0)
    const ftsCount = Number(ftsCountRs.rows[0]?.count ?? 0)
    const storedVersion = versionRs.rows[0]?.value ? String(versionRs.rows[0].value) : ''
    if (blockCount === ftsCount && storedVersion === FTS_TOKENIZER_VERSION) {
      return false
    }
    await rebuildFtsIndex()
    return true
  })
}

export async function searchBlocksFts(
  kbIds: number[],
  query: string,
  options?: { fileIds?: number[]; limit?: number }
): Promise<KbFtsHit[]> {
  if (!fts5Available || kbIds.length === 0) {
    return []
  }
  const matchQuery = buildFtsMatchQuery(query)
  if (!matchQuery) {
    return []
  }
  const client = getDatabase()
  const kbPlaceholders = kbIds.map(() => '?').join(',')
  const args: Array<string | number> = [matchQuery, ...kbIds]
  let fileFilterSql = ''
  const fileIds = options?.fileIds?.filter((id) => Number.isFinite(id))
  if (fileIds && fileIds.length > 0) {
    const filePlaceholders = fileIds.map(() => '?').join(',')
    fileFilterSql = ` AND b.file_id IN (${filePlaceholders})`
    args.push(...fileIds)
  }
  const limit = Math.max(1, Math.min(options?.limit ?? 40, 100))
  args.push(limit)

  const rs = await client.execute({
    sql: `SELECT b.id, b.kb_id, b.file_id, b.block_index, bm25(kb_block_fts, 1.0, 2.0, 2.0) AS rank
          FROM kb_block_fts
          JOIN kb_block b ON b.id = kb_block_fts.rowid
          WHERE kb_block_fts MATCH ? AND b.kb_id IN (${kbPlaceholders})${fileFilterSql}
          ORDER BY rank ASC
          LIMIT ?`,
    args,
  })

  return rs.rows.map((row) => ({
    blockId: Number(row.id),
    kbId: Number(row.kb_id),
    fileId: Number(row.file_id),
    blockIndex: Number(row.block_index),
    bm25Score: Number(row.rank ?? 0),
  }))
}

export async function getBlocksByCompositeKeys(
  requests: Array<{ kbId: number; fileId: number; chunkIndex: number }>
): Promise<
  Array<{
    id: number
    kbId: number
    kbName: string
    fileId: number
    filename: string
    mimeType: string
    chunkIndex: number
    sectionPath?: string
    pageStart?: number
    pageEnd?: number
    text: string
  }>
> {
  if (requests.length === 0) {
    return []
  }
  const client = getDatabase()
  const placeholders = requests.map(() => '(?,?,?)').join(',')
  const args = requests.flatMap((item) => [item.kbId, item.fileId, item.chunkIndex])
  const rs = await client.execute({
    sql: `SELECT b.id, b.kb_id, kb.name AS kb_name, b.file_id, f.filename, f.mime_type, b.block_index, b.section_path, b.page_start, b.page_end, b.text
          FROM kb_block b
          JOIN kb_file f ON b.file_id = f.id
          JOIN knowledge_base kb ON b.kb_id = kb.id
          WHERE (b.kb_id, b.file_id, b.block_index) IN (${placeholders})`,
    args,
  })

  const byKey = new Map<
    string,
    {
      id: number
      kbId: number
      kbName: string
      fileId: number
      filename: string
      mimeType: string
      chunkIndex: number
      sectionPath?: string
      pageStart?: number
      pageEnd?: number
      text: string
    }
  >()
  for (const row of rs.rows) {
    const kbId = Number(row.kb_id)
    const fileId = Number(row.file_id)
    const chunkIndex = Number(row.block_index)
    byKey.set(`${kbId}:${fileId}:${chunkIndex}`, {
      id: Number(row.id),
      kbId,
      kbName: String(row.kb_name ?? ''),
      fileId,
      filename: String(row.filename ?? ''),
      mimeType: String(row.mime_type ?? ''),
      chunkIndex,
      sectionPath: row.section_path ? String(row.section_path) : undefined,
      pageStart: row.page_start !== null && row.page_start !== undefined ? Number(row.page_start) : undefined,
      pageEnd: row.page_end !== null && row.page_end !== undefined ? Number(row.page_end) : undefined,
      text: String(row.text ?? ''),
    })
  }

  const ordered: Array<{
    id: number
    kbId: number
    kbName: string
    fileId: number
    filename: string
    mimeType: string
    chunkIndex: number
    sectionPath?: string
    pageStart?: number
    pageEnd?: number
    text: string
  }> = []
  for (const request of requests) {
    const found = byKey.get(`${request.kbId}:${request.fileId}:${request.chunkIndex}`)
    if (found) {
      ordered.push(found)
    }
  }
  return ordered
}

export async function getFileOutline(kbId: number, fileId: number): Promise<KbFileOutline | null> {
  const client = getDatabase()
  const fileRes = await client.execute({
    sql: 'SELECT id, filename FROM kb_file WHERE kb_id = ? AND id = ?',
    args: [kbId, fileId],
  })
  const fileRow = fileRes.rows[0]
  if (!fileRow) {
    return null
  }
  const blocks = await listFileBlocks(fileId)
  const sections: KbFileOutlineSection[] = []
  for (const block of blocks) {
    const sectionPath = block.sectionPath?.trim()
    if (!sectionPath) {
      continue
    }
    const prev = sections[sections.length - 1]
    if (prev && prev.sectionPath === sectionPath) {
      prev.endBlock = block.blockIndex
      if (block.pageStart !== undefined) {
        prev.pageStart = prev.pageStart !== undefined ? Math.min(prev.pageStart, block.pageStart) : block.pageStart
      }
      if (block.pageEnd !== undefined) {
        prev.pageEnd = prev.pageEnd !== undefined ? Math.max(prev.pageEnd, block.pageEnd) : block.pageEnd
      }
    } else {
      sections.push({
        sectionPath,
        startBlock: block.blockIndex,
        endBlock: block.blockIndex,
        pageStart: block.pageStart,
        pageEnd: block.pageEnd,
      })
    }
  }
  return {
    kbId,
    fileId,
    filename: String(fileRow.filename ?? ''),
    totalBlocks: blocks.length,
    sections,
  }
}

export async function backfillLegacyBlocks(): Promise<{ backfilledFiles: number; removedOrphanBlocks: number }> {
  const client = getDatabase()
  const removedOrphanBlocks = await reconcileOrphanBlocks()
  await ensureFtsIndexConsistent()
  const missingFiles = await client.execute({
    sql: `SELECT f.id, f.kb_id
          FROM kb_file f
          WHERE f.status = 'done'
            AND COALESCE(f.chunk_count, 0) > 0
            AND NOT EXISTS (SELECT 1 FROM kb_block b WHERE b.file_id = f.id)`,
    args: [],
  })

  if (missingFiles.rows.length === 0) {
    return { backfilledFiles: 0, removedOrphanBlocks }
  }

  const filesByKb = new Map<number, Set<number>>()
  for (const row of missingFiles.rows) {
    const kbId = Number(row.kb_id)
    const fileId = Number(row.id)
    const set = filesByKb.get(kbId) ?? new Set<number>()
    set.add(fileId)
    filesByKb.set(kbId, set)
  }

  let backfilledFiles = 0
  for (const [kbId, fileIdSet] of filesByKb.entries()) {
    const tableName = await getKnowledgeBaseVectorTable(kbId)
    const tableExists = await client.execute({
      sql: `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`,
      args: [tableName],
    })
    if (tableExists.rows.length === 0) {
      continue
    }

    const vectorRows = await client.execute({
      sql: `SELECT metadata FROM ${tableName}`,
      args: [],
    })

    const blocksByFile = new Map<number, Map<number, KbBlockInput>>()
    for (const row of vectorRows.rows) {
      if (typeof row.metadata !== 'string') {
        continue
      }
      try {
        const metadata = JSON.parse(row.metadata) as Record<string, unknown>
        const fileId = Number(metadata.fileId)
        const chunkIndex = Number(metadata.chunkIndex)
        const text = typeof metadata.text === 'string' ? metadata.text : ''
        if (!fileIdSet.has(fileId) || !Number.isInteger(chunkIndex) || chunkIndex < 0 || !text) {
          continue
        }
        const fileBlocks = blocksByFile.get(fileId) ?? new Map<number, KbBlockInput>()
        if (!fileBlocks.has(chunkIndex)) {
          fileBlocks.set(chunkIndex, {
            blockIndex: chunkIndex,
            sectionPath: typeof metadata.sectionPath === 'string' ? metadata.sectionPath : undefined,
            pageStart: typeof metadata.pageStart === 'number' ? metadata.pageStart : undefined,
            pageEnd: typeof metadata.pageEnd === 'number' ? metadata.pageEnd : undefined,
            text,
          })
        }
        blocksByFile.set(fileId, fileBlocks)
      } catch {}
    }

    for (const [fileId, blockMap] of blocksByFile.entries()) {
      const sorted = [...blockMap.values()].sort((a, b) => a.blockIndex - b.blockIndex)
      if (sorted.length === 0) {
        continue
      }
      const inserted = await withTransaction(async () => {
        const stillExists = await client.execute({
          sql: `SELECT id, filename FROM kb_file
                WHERE id = ? AND status = ?
                  AND COALESCE(index_version, 1) < 2
                  AND NOT EXISTS (SELECT 1 FROM kb_block b WHERE b.file_id = kb_file.id)`,
          args: [fileId, 'done'],
        })
        const row = stillExists.rows[0]
        if (!row) {
          return false
        }
        await replaceFileBlocks(kbId, fileId, sorted, row.filename ? String(row.filename) : '')
        return true
      })
      if (inserted) {
        backfilledFiles += 1
      }
      await yieldToEventLoop()
    }
  }

  await ensureFtsIndexConsistent()
  return { backfilledFiles, removedOrphanBlocks }
}
