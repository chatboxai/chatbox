import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionRowSqlBindValue } from '@chatbox/core'
import type { SessionRowSnapshot } from '@chatbox/core/ports'
import type { MessageRow, ThreadRow } from '@chatbox/core/session/session-tree'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type NodeSessionRowSqlDatabase,
  openNodeSessionRowDatabase,
} from '../../../../packages/chatbox-core/src/persistence/node-sqlite.test-support'
import {
  projectRowFixture as projectFactsFixture,
  storageRowFixture,
} from '../../../../packages/chatbox-core/src/ports/testing/session-row-fixtures'
import { SQLiteSessionRowStore } from '../SQLiteSessionRowStorage'

const mockDatabase = vi.hoisted(() => ({
  open: vi.fn(),
  execute: vi.fn(),
  executeSet: vi.fn(),
  query: vi.fn(),
}))

const mockConnection = vi.hoisted(() => ({
  closeConnection: vi.fn(),
  createConnection: vi.fn(),
}))

const mockLogger = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  log: vi.fn(),
}))

vi.mock('@/lib/utils', () => ({
  getLogger: () => mockLogger,
}))

vi.mock('@capacitor-community/sqlite', () => ({
  CapacitorSQLite: {},
  // biome-ignore lint/complexity/useArrowFunction: SQLiteConnection is constructed with new.
  SQLiteConnection: vi.fn(function () {
    return mockConnection
  }),
}))

const SESSION_COUNT = 40
const LONG_NAME = 'n'.repeat(1500)

function sessionSnapshot(sessionId: string): SessionRowSnapshot {
  const thread: ThreadRow = {
    sessionId,
    threadId: 'thread-active',
    threadOrder: -1,
    name: LONG_NAME,
    createdAt: 1_000,
    rootMessageId: null,
    activeLeafMessageId: null,
    compactionPoints: [],
  }
  const message: MessageRow = {
    sessionId,
    threadId: 'thread-active',
    messageId: 'm1',
    parentMessageId: null,
    activeChildId: null,
    siblingOrder: 0,
    kind: 'message',
    status: 'settled',
    createdAt: 1_000,
    updatedAt: 1_000,
    branchId: null,
    message: { id: 'm1', role: 'user', contentParts: [{ type: 'text', text: `hello ${sessionId} ${LONG_NAME}` }] },
  }
  return storageRowFixture(
    projectFactsFixture({
      revision: 1,
      record: { id: sessionId, type: 'chat', name: sessionId, activeThreadId: 'thread-active', storageFormat: 'rows' },
      rows: { sessionId, threads: [thread], messages: [message] },
    })
  )
}

const opened: NodeSessionRowSqlDatabase[] = []
let directory = ''

function openStore(filename: string) {
  const database = openNodeSessionRowDatabase(filename)
  opened.push(database)
  mockDatabase.execute.mockImplementation((sql: string) => database.execute(sql))
  mockDatabase.query.mockImplementation(async (sql: string, params: SessionRowSqlBindValue[] = []) => ({
    values: await database.query(sql, params),
  }))
  mockDatabase.executeSet.mockImplementation(
    async (batch: Array<{ statement: string; values: SessionRowSqlBindValue[] }>) => {
      await database.executeBatch(batch.map((row) => ({ sql: row.statement, params: row.values })))
      return { changes: { changes: 1 } }
    }
  )
  return { database, store: new SQLiteSessionRowStore() }
}

function corruptRightmostTableLeaf(filename: string, rootPage: number): void {
  const file = new Uint8Array(readFileSync(filename))
  const view = new DataView(file.buffer)
  const pageSize = view.getUint16(16)
  let page = rootPage
  while (file[(page - 1) * pageSize] === 0x05) page = view.getUint32((page - 1) * pageSize + 8)
  expect(file[(page - 1) * pageSize]).toBe(0x0d)
  file.fill(0xff, (page - 1) * pageSize, page * pageSize)
  writeFileSync(filename, file)
}

describe('SQLiteSessionRowStore with a corrupt table page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    directory = mkdtempSync(join(tmpdir(), 'chatbox-row-corruption-'))
    mockConnection.closeConnection.mockResolvedValue(undefined)
    mockConnection.createConnection.mockResolvedValue(mockDatabase)
    mockDatabase.open.mockResolvedValue(undefined)
  })

  afterEach(() => {
    for (const database of opened.splice(0)) database.close()
    rmSync(directory, { recursive: true, force: true })
  })

  async function seedThenCorrupt(table: string) {
    const filename = join(directory, 'chatbox-messages.db')
    const healthy = openStore(filename)
    await healthy.store.initialize()
    for (let index = 0; index < SESSION_COUNT; index++) {
      await healthy.store.writeRows(sessionSnapshot(`session-${index}`), null)
    }
    const [{ rootpage }] = await healthy.database.query<{ rootpage: number }>(
      "SELECT rootpage FROM sqlite_master WHERE type = 'table' AND name = ?",
      [table]
    )
    const schema = await readSchema(healthy.database, table)
    healthy.database.close()
    opened.splice(opened.indexOf(healthy.database), 1)
    corruptRightmostTableLeaf(filename, rootpage)
    const damaged = openStore(filename)
    await damaged.store.initialize()
    return { ...damaged, schema }
  }

  function readSchema(database: NodeSessionRowSqlDatabase, table: string) {
    return database.query<{ type: string; name: string; sql: string }>(
      'SELECT type, name, sql FROM sqlite_master WHERE tbl_name = ? AND sql IS NOT NULL ORDER BY type, name',
      [table]
    )
  }

  function rebuildReport() {
    return mockLogger.info.mock.calls.find(
      ([message]) => message === 'SQLite session row store rebuilt corrupt row tables'
    )?.[1] as { tables: Array<{ table: string; indexedRows: number; salvagedRows: number; lostSessionCount: number }> }
  }

  it.each(['session_threads', 'session_messages'])(
    'rebuilds a corrupt %s table so a new conversation can be saved',
    async (table) => {
      const damaged = await seedThenCorrupt(table)

      await expect(damaged.store.writeRows(sessionSnapshot('session-new'), null)).resolves.toBeUndefined()

      await expect(damaged.store.readSnapshot('session-new')).resolves.toMatchObject({
        revision: 1,
        rows: { threads: [{ threadId: 'thread-active', name: LONG_NAME }], messages: [{ messageId: 'm1' }] },
      })
      await expect(damaged.store.readSnapshot('session-0')).resolves.toMatchObject({
        rows: { threads: [{ threadId: 'thread-active' }], messages: [{ messageId: 'm1' }] },
      })
      await expect(damaged.database.query(`PRAGMA quick_check(${table})`)).resolves.toEqual([{ quick_check: 'ok' }])
      await expect(readSchema(damaged.database, table)).resolves.toEqual(damaged.schema)
      const quarantined = await damaged.database.query<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE ?",
        [`${table}_corrupt_%`]
      )
      expect(quarantined).toHaveLength(1)
      await expect(
        damaged.database.query(
          `SELECT count(*) AS count FROM ${quarantined[0].name} INDEXED BY sqlite_autoindex_${quarantined[0].name}_1`
        )
      ).resolves.toEqual([{ count: SESSION_COUNT }])

      const report = rebuildReport()
      expect(report.tables).toHaveLength(1)
      expect(report.tables[0]).toMatchObject({ table, indexedRows: SESSION_COUNT })
      expect(report.tables[0].salvagedRows).toBeGreaterThan(0)
      expect(report.tables[0].salvagedRows).toBeLessThan(SESSION_COUNT)
      expect(report.tables[0].lostSessionCount).toBe(SESSION_COUNT - report.tables[0].salvagedRows)
      expect(JSON.stringify(mockLogger.info.mock.calls)).not.toContain('hello session')
    }
  )

  it('keeps salvaged rows of an older conversation readable after the rebuild', async () => {
    const damaged = await seedThenCorrupt('session_threads')

    await expect(damaged.store.readSnapshot('session-1')).resolves.toMatchObject({
      rows: { threads: [{ threadId: 'thread-active' }], messages: [{ messageId: 'm1' }] },
    })
    await damaged.store.writeRows(sessionSnapshot('session-new'), null)
    expect(rebuildReport().tables.map((entry) => entry.table)).toEqual(['session_threads'])
    await expect(damaged.store.listSessionIds()).resolves.toContain('session-new')
  })
})
