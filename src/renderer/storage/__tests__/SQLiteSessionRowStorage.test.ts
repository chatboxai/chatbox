import type { SessionRowSqlBindValue } from '@chatbox/core'
import { CAPACITOR_MESSAGE_ROWS_SCHEMA_SQL } from '@chatbox/core'
import { SESSION_TRANSCRIPT_SCHEMA_SQL } from '@chatbox/core/persistence'
import type { SessionRowCommit, SessionRowSnapshot, SessionRows } from '@chatbox/core/ports'
import type { MessageRow, ThreadRow } from '@chatbox/core/session/session-tree'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type NodeSessionRowSqlDatabase,
  openNodeSessionRowDatabase,
} from '../../../../packages/chatbox-core/src/persistence/node-sqlite.test-support'
import { SESSION_RESOURCE_LIBRARY_SCHEMA_SQL } from '../../../../packages/chatbox-core/src/persistence/session-resource-library-sql'
import { SESSION_ROW_PROJECTION_SCHEMA_SQL } from '../../../../packages/chatbox-core/src/persistence/session-row-projection-sql'
import { SESSION_TEXT_TOKEN_SCHEMA_SQL } from '../../../../packages/chatbox-core/src/persistence/session-text-token-sql'
import { SESSION_TOKEN_CACHE_SQL } from '../../../../packages/chatbox-core/src/persistence/session-token-cache-sql'
import {
  projectRowFixture as projectFactsFixture,
  storageRowFixture,
} from '../../../../packages/chatbox-core/src/ports/testing/session-row-fixtures'
import { SQLiteSessionRowStore } from '../SQLiteSessionRowStorage'

const mockDatabase = vi.hoisted(() => ({
  open: vi.fn(),
  execute: vi.fn(),
  run: vi.fn(),
  executeSet: vi.fn(),
  beginTransaction: vi.fn(),
  commitTransaction: vi.fn(),
  rollbackTransaction: vi.fn(),
  query: vi.fn(),
  close: vi.fn(),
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

function threadRow(threadId: string, overrides: Partial<ThreadRow> = {}): ThreadRow {
  return {
    sessionId: 'session-1',
    threadId,
    threadOrder: -1,
    name: threadId,
    createdAt: 1_000,
    rootMessageId: null,
    activeLeafMessageId: null,
    compactionPoints: [],
    ...overrides,
  }
}

function messageRow(messageId: string, overrides: Partial<MessageRow> = {}): MessageRow {
  return {
    sessionId: 'session-1',
    threadId: 'thread-active',
    messageId,
    parentMessageId: null,
    activeChildId: null,
    siblingOrder: 0,
    kind: 'message',
    status: 'settled',
    createdAt: 1_000,
    updatedAt: 1_000,
    branchId: null,
    message: { id: messageId, role: 'user', contentParts: [] },
    ...overrides,
  }
}

function commit(revision: number): SessionRowCommit {
  return {
    revision,
    record: {
      id: 'session-1',
      type: 'chat',
      name: 'session-1',
      activeThreadId: 'thread-active',
      storageFormat: 'rows',
    },
  }
}

function snapshot(rows: SessionRows, revision = 1): SessionRowSnapshot {
  return { rows, ...commit(revision) }
}

function statementsOf(call: number): string[] {
  const set = mockDatabase.executeSet.mock.calls[call][0] as Array<{ statement: string }>
  return set.map((entry) => entry.statement)
}

function insertedRows(table: string): unknown[][] {
  return mockDatabase.executeSet.mock.calls.flatMap((call) =>
    (call[0] as Array<{ statement: string; values: unknown[] }>)
      .filter((entry) => entry.statement.startsWith(`INSERT OR REPLACE INTO ${table} (`))
      .flatMap((entry) => {
        const width = entry.statement
          .slice(entry.statement.indexOf('(') + 1, entry.statement.indexOf(')'))
          .split(',').length
        return Array.from({ length: entry.values.length / width }, (_, index) =>
          entry.values.slice(index * width, (index + 1) * width)
        )
      })
  )
}

const databases: NodeSessionRowSqlDatabase[] = []
afterEach(() => {
  for (const database of databases.splice(0)) database.close()
})
function realBridge() {
  const database = openNodeSessionRowDatabase()
  databases.push(database)
  mockDatabase.execute.mockImplementation((sql: string) => database.execute(sql))
  mockDatabase.query.mockImplementation(async (sql: string, params: SessionRowSqlBindValue[] = []) => ({
    values: await database.query(sql, params),
  }))
  mockDatabase.executeSet.mockImplementation(
    async (batch: Array<{ statement: string; values: SessionRowSqlBindValue[] }>, transaction: boolean) => {
      expect(transaction).toBe(true)
      await database.executeBatch(batch.map((row) => ({ sql: row.statement, params: row.values })))
      return { changes: { changes: 1 } }
    }
  )
  return new SQLiteSessionRowStore()
}

describe('SQLiteSessionRowStore', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockConnection.closeConnection.mockResolvedValue(undefined)
    mockConnection.createConnection.mockResolvedValue(mockDatabase)
    mockDatabase.open.mockResolvedValue(undefined)
    mockDatabase.execute.mockResolvedValue({ changes: { changes: 0 } })
    mockDatabase.executeSet.mockResolvedValue({ changes: { changes: 1 } })
    mockDatabase.beginTransaction.mockResolvedValue({ changes: { changes: 0 } })
    mockDatabase.commitTransaction.mockResolvedValue({ changes: { changes: 0 } })
    mockDatabase.rollbackTransaction.mockResolvedValue({ changes: { changes: 0 } })
    mockDatabase.query.mockResolvedValue({ values: [] })
  })

  it('retries a busy open without logging untrusted SQLite text', async () => {
    mockDatabase.open.mockRejectedValueOnce(
      new Error(
        'Open: Cannot open the DB stage=checkDB rc=5 extended=5 dbBytes=8192 journal=true wal=false shm=false /private/SECRET'
      )
    )
    const store = new SQLiteSessionRowStore()
    await Promise.all([store.initialize(), store.initialize()])
    expect(mockDatabase.open).toHaveBeenCalledTimes(2)
    expect(mockDatabase.execute).toHaveBeenCalledOnce()
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        stage: 'open',
        sqliteCode: 5,
        extendedCode: 5,
        nativeStage: 'checkDB',
        journal: true,
        wal: false,
        shm: false,
        dbBytes: 8192,
      })
    )
    expect(JSON.stringify(mockLogger.warn.mock.calls)).not.toContain('SECRET')
  })

  it.each([261, 517, 773])(
    'retries Android extended SQLITE_BUSY code %i and preserves it in diagnostics',
    async (code) => {
      mockDatabase.open.mockRejectedValueOnce(new Error(`Open: database is locked (code ${code} SQLITE_BUSY)`))
      const store = new SQLiteSessionRowStore()
      await store.initialize()
      expect(mockDatabase.open).toHaveBeenCalledTimes(2)
      expect(mockLogger.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ sqliteCode: code }))
    }
  )

  it('bounds automatic retries on Android transaction contention', async () => {
    const busy = new Error('Execute: Failed in beginTransactiondatabase is locked (code 5)')
    mockDatabase.execute.mockRejectedValue(busy)
    const store = new SQLiteSessionRowStore()
    await expect(store.initialize()).rejects.toMatchObject({ cause: busy })
    expect(mockDatabase.execute).toHaveBeenCalledTimes(3)
    mockDatabase.execute.mockResolvedValue({ changes: { changes: 0 } })
    await expect(store.initialize()).resolves.toBeUndefined()
  })

  it.each(['rc=11', 'rc=26', 'rc=8 extended=776', '(code 776 SQLITE_READONLY_ROLLBACK)', 'code 50', 'unknown'])(
    'does not automatically retry or rebuild on open failure %s',
    async (detail) => {
      const error = new Error('Open: ' + detail + ' /private/SECRET')
      mockDatabase.open.mockRejectedValueOnce(error)
      const store = new SQLiteSessionRowStore()
      await expect(store.initialize()).rejects.toMatchObject({ cause: error })
      expect(mockDatabase.open).toHaveBeenCalledOnce()
      expect(mockDatabase.execute).not.toHaveBeenCalled()
      expect(mockLogger.error).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ stage: 'open' }))
      expect(JSON.stringify(mockLogger.error.mock.calls)).not.toContain('SECRET')
    }
  )

  it('creates the row tables once on repeated initialization', async () => {
    const store = new SQLiteSessionRowStore()

    await store.initialize()
    await store.initialize()

    expect(mockConnection.createConnection).toHaveBeenCalledWith(
      'chatbox-messages',
      false,
      'no-encryption',
      1,
      false,
      true
    )
    expect(
      mockDatabase.execute.mock.calls.filter(([sql]) =>
        String(sql).includes('CREATE TABLE IF NOT EXISTS session_threads (')
      )
    ).toHaveLength(1)
    const sql = mockDatabase.execute.mock.calls[0][0] as string
    expect(sql.replace(/\s+/g, ' ').trim()).toBe(
      (
        CAPACITOR_MESSAGE_ROWS_SCHEMA_SQL +
        SESSION_TEXT_TOKEN_SCHEMA_SQL +
        SESSION_TRANSCRIPT_SCHEMA_SQL +
        SESSION_TOKEN_CACHE_SQL +
        SESSION_ROW_PROJECTION_SCHEMA_SQL +
        SESSION_RESOURCE_LIBRARY_SCHEMA_SQL
      )
        .replace(/\s+/g, ' ')
        .trim()
    )
    expect(sql).toContain(';\nCREATE TABLE')
  })

  it('waits for a previous connection to close before creating a replacement', async () => {
    let releaseClose: () => void = () => {}
    mockConnection.closeConnection.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseClose = resolve
        })
    )
    const store = new SQLiteSessionRowStore()

    const initialization = store.initialize()
    await vi.waitFor(() => expect(mockConnection.closeConnection).toHaveBeenCalledOnce())
    expect(mockConnection.createConnection).not.toHaveBeenCalled()

    releaseClose()
    await initialization
    expect(mockConnection.createConnection).toHaveBeenCalledOnce()
  })

  it('continues opening when closing a missing connection rejects asynchronously', async () => {
    mockConnection.closeConnection.mockRejectedValueOnce(new Error('connection does not exist'))
    const store = new SQLiteSessionRowStore()

    await expect(store.initialize()).resolves.toBeUndefined()

    expect(mockConnection.createConnection).toHaveBeenCalledOnce()
    expect(mockDatabase.open).toHaveBeenCalledOnce()
  })

  it('publishes a whole session from staging in one final transaction', async () => {
    const store = new SQLiteSessionRowStore()

    await store.writeRows(
      snapshot({
        sessionId: 'session-1',
        threads: [threadRow('thread-active')],
        messages: [messageRow('m1'), messageRow('m2', { siblingOrder: 1, parentMessageId: 'm1' })],
      })
    )

    expect(mockDatabase.executeSet).toHaveBeenCalledTimes(3)
    expect(mockDatabase.executeSet.mock.calls.every((call) => call[1] === true)).toBe(true)
    expect(statementsOf(0)).toEqual([
      'INSERT INTO session_row_staging_mutations (mutation_id, created_at) VALUES (?, ?)',
      'DELETE FROM session_threads_staging WHERE mutation_id = ?',
      'DELETE FROM session_messages_staging WHERE mutation_id = ?',
    ])
    expect(statementsOf(1)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('INSERT OR REPLACE INTO session_threads_staging'),
        expect.stringContaining('INSERT OR REPLACE INTO session_messages_staging'),
      ])
    )
    expect(statementsOf(2)).toEqual(
      expect.arrayContaining([
        'DELETE FROM session_threads WHERE session_id = ?',
        'DELETE FROM session_messages WHERE session_id = ?',
        expect.stringContaining('INSERT INTO session_threads'),
        expect.stringContaining('INSERT INTO session_messages'),
      ])
    )
    expect(mockDatabase.run).not.toHaveBeenCalled()
  })

  it('publishes local edits atomically without replacing unrelated session rows', async () => {
    const store = realBridge()
    const initial = projectRowFixture(
      snapshot({ sessionId: 'session-1', threads: [threadRow('thread-active')], messages: [messageRow('m1')] })
    )
    await store.writeRows(initial)
    mockDatabase.executeSet.mockClear()
    const changed = {
      ...initial.rows.messages[0],
      message: { ...initial.rows.messages[0].message, contentParts: [{ type: 'text' as const, text: 'edited' }] },
    }
    await store.applyDiff(
      { sessionId: 'session-1', threads: { upsert: [], delete: [] }, messages: { upsert: [changed], delete: [] } },
      { ...initial, revision: 2 },
      1
    )
    expect(mockDatabase.executeSet.mock.calls.every((call) => call[1] === true)).toBe(true)
    const statements = mockDatabase.executeSet.mock.calls.flatMap((_call, index) => statementsOf(index))
    expect(statements).toContainEqual(expect.stringContaining('session_row_revision_guard'))
    expect(statements).not.toContain('DELETE FROM session_messages WHERE session_id = ?')
    expect(
      (await store.readMessages({ sessionId: 'session-1', messageIds: ['m1'] }))?.messages[0].message.contentParts
    ).toEqual(changed.message.contentParts)
    expect(await store.getRevision('session-1')).toBe(2)
  })

  it('stages oversized local edits within each native bridge budget', async () => {
    const store = realBridge()
    const initial = projectRowFixture(
      snapshot({ sessionId: 'session-1', threads: [threadRow('thread-active')], messages: [messageRow('m1')] })
    )
    await store.writeRows(initial)
    mockDatabase.executeSet.mockClear()
    const changed = {
      ...initial.rows.messages[0],
      message: {
        ...initial.rows.messages[0].message,
        contentParts: [{ type: 'text' as const, text: 'x'.repeat(600 * 1024) }],
      },
    }
    await store.applyDiff(
      { sessionId: 'session-1', threads: { upsert: [], delete: [] }, messages: { upsert: [changed], delete: [] } },
      { ...initial, revision: 2 },
      1
    )
    expect(mockDatabase.executeSet.mock.calls.length).toBeGreaterThan(3)
    for (const call of mockDatabase.executeSet.mock.calls) {
      expect(call[1]).toBe(true)
      expect(new TextEncoder().encode(JSON.stringify(call[0])).byteLength).toBeLessThanOrEqual(480 * 1024)
    }
    expect(
      (await store.readMessages({ sessionId: 'session-1', messageIds: ['m1'] }))?.messages[0].message.contentParts
    ).toEqual(changed.message.contentParts)
  })

  it('rejects an invalid diff without reaching the bridge', async () => {
    const store = new SQLiteSessionRowStore()

    await expect(
      store.applyDiff(
        {
          sessionId: 'session-1',
          threads: { upsert: [], delete: [] },
          messages: { upsert: [messageRow('')], delete: ['m1'] },
        },
        commit(2)
      )
    ).rejects.toMatchObject({ name: 'SessionRowStoreError', operation: 'apply-diff' })

    expect(mockDatabase.executeSet).not.toHaveBeenCalled()
  })

  it('chunks oversized payloads into bounded transactional bridge calls', async () => {
    const store = new SQLiteSessionRowStore()
    const payload = 'x'.repeat(300 * 1024)
    const bigMessage = (messageId: string, siblingOrder: number) =>
      messageRow(messageId, {
        siblingOrder,
        message: { id: messageId, role: 'user', contentParts: [{ type: 'text', text: payload }] },
      })

    await store.writeRows(
      snapshot({
        sessionId: 'session-1',
        threads: [threadRow('thread-active')],
        messages: [bigMessage('m1', 0), bigMessage('m2', 1), bigMessage('m3', 2)],
      })
    )

    expect(mockDatabase.executeSet.mock.calls.length).toBeGreaterThanOrEqual(4)
    for (const call of mockDatabase.executeSet.mock.calls) {
      expect(call[1]).toBe(true)
      expect(new TextEncoder().encode(JSON.stringify(call[0])).byteLength).toBeLessThanOrEqual(512 * 1024)
    }
    expect(mockDatabase.beginTransaction).not.toHaveBeenCalled()
    expect(mockDatabase.commitTransaction).not.toHaveBeenCalled()
    expect(mockDatabase.rollbackTransaction).not.toHaveBeenCalled()
    const writtenIds = insertedRows('session_messages_staging').map((values) => values[2])
    expect(writtenIds).toEqual(['m1', 'm2', 'm3'])
  })

  it.each([1000, 2000])('keeps serialization work linear for %i staged messages', async (count) => {
    const store = new SQLiteSessionRowStore()
    const encode = TextEncoder.prototype.encode
    let serializedStatementCharacters = 0
    const encoding = vi.spyOn(TextEncoder.prototype, 'encode').mockImplementation(function (this: TextEncoder, value) {
      if (value?.includes('"statement":')) serializedStatementCharacters += value.length
      return encode.call(this, value)
    })
    try {
      await store.writeRows(
        snapshot({
          sessionId: 'session-1',
          threads: [threadRow('thread-active')],
          messages: Array.from({ length: count }, (_, index) => messageRow(`m${index}`, { siblingOrder: index })),
        })
      )
    } finally {
      encoding.mockRestore()
    }
    const sentCharacters = mockDatabase.executeSet.mock.calls.reduce(
      (total, call) => total + JSON.stringify(call[0]).length,
      0
    )
    expect(serializedStatementCharacters).toBeLessThan(sentCharacters * 4)
    expect(mockDatabase.executeSet.mock.calls.every((call) => call[1] === true)).toBe(true)
    for (const call of mockDatabase.executeSet.mock.calls) {
      expect(new TextEncoder().encode(JSON.stringify(call[0])).byteLength).toBeLessThanOrEqual(512 * 1024)
    }
  })

  it('serializes replacement messages only as the bridge consumes each bounded batch', async () => {
    const store = new SQLiteSessionRowStore()
    const count = 100
    const contentParts = [{ type: 'text' as const, text: 'x'.repeat(64 * 1024) }]
    let serializedMessages = 0
    const messages = Array.from({ length: count }, (_, index) => {
      const row = messageRow(`m${index}`, { siblingOrder: index })
      Object.defineProperty(row.message, 'contentParts', {
        enumerable: true,
        get: () => {
          serializedMessages += 1
          return contentParts
        },
      })
      return row
    })
    let releaseBatch: () => void = () => {}
    const batchPending = new Promise<void>((resolve) => {
      releaseBatch = resolve
    })
    let batchStarted = false
    mockDatabase.executeSet.mockImplementation(async (batch: Array<{ statement: string }>) => {
      if (
        !batchStarted &&
        batch.some((entry) => entry.statement.includes('INSERT OR REPLACE INTO session_messages_staging'))
      ) {
        batchStarted = true
        await batchPending
      }
      return { changes: { changes: 1 } }
    })

    const writing = store.writeRows(
      snapshot({ sessionId: 'session-1', threads: [threadRow('thread-active')], messages })
    )
    try {
      await vi.waitFor(() => expect(batchStarted).toBe(true))
      expect(serializedMessages).toBeGreaterThan(0)
      // One native batch plus its lookahead message, not the remaining session.
      expect(serializedMessages).toBeLessThanOrEqual(9)
    } finally {
      releaseBatch()
      await writing
    }
    expect(serializedMessages).toBe(count)
  })

  it('stores a complete multi-megabyte Unicode message using bounded transport', async () => {
    const store = realBridge()
    const payload = `${'中文😀\\'.repeat(256 * 1024)}tail`
    const row = messageRow('huge', {
      message: { id: 'huge', role: 'user', contentParts: [{ type: 'text', text: payload }] },
    })

    await store.writeRows(snapshot({ sessionId: 'session-1', threads: [threadRow('thread-active')], messages: [row] }))

    const stored = await store.readMessages({ sessionId: 'session-1', messageIds: ['huge'] })
    expect(stored?.messages.map(({ message }) => message)).toEqual([row.message])
    expect(insertedRows('session_messages_staging')).toHaveLength(1)
    expect(mockDatabase.executeSet.mock.calls.every((call) => call[1] === true)).toBe(true)
    for (const call of mockDatabase.executeSet.mock.calls) {
      expect(new TextEncoder().encode(JSON.stringify(call[0])).byteLength).toBeLessThanOrEqual(512 * 1024)
    }
  })

  it('leaves current rows untouched when staging an oversized batch fails', async () => {
    const store = new SQLiteSessionRowStore()
    const payload = 'x'.repeat(300 * 1024)
    const bigMessage = (messageId: string, siblingOrder: number) =>
      messageRow(messageId, {
        siblingOrder,
        message: { id: messageId, role: 'user', contentParts: [{ type: 'text', text: payload }] },
      })
    mockDatabase.executeSet.mockResolvedValueOnce({ changes: { changes: 1 } }).mockRejectedValueOnce(new Error('boom'))

    await expect(
      store.writeRows(
        snapshot({
          sessionId: 'session-1',
          threads: [threadRow('thread-active')],
          messages: [bigMessage('m1', 0), bigMessage('m2', 1), bigMessage('m3', 2)],
        })
      )
    ).rejects.toMatchObject({ name: 'SessionRowStoreError', operation: 'write-rows' })

    expect(mockDatabase.beginTransaction).not.toHaveBeenCalled()
    expect(mockDatabase.commitTransaction).not.toHaveBeenCalled()
    expect(mockDatabase.rollbackTransaction).not.toHaveBeenCalled()
    const attempted = mockDatabase.executeSet.mock.calls.flatMap((_call, index) => statementsOf(index))
    expect(attempted).not.toContain('DELETE FROM session_threads WHERE session_id = ?')
    expect(attempted).not.toContain('DELETE FROM session_messages WHERE session_id = ?')
  })

  it('keeps the old snapshot when the final publish transaction fails', async () => {
    const store = new SQLiteSessionRowStore()
    mockDatabase.executeSet
      .mockResolvedValueOnce({ changes: { changes: 1 } })
      .mockResolvedValueOnce({ changes: { changes: 1 } })
      .mockRejectedValueOnce(new Error('publish failed'))
      .mockResolvedValueOnce({ changes: { changes: 1 } })

    await expect(
      store.writeRows(
        snapshot({
          sessionId: 'session-1',
          threads: [threadRow('thread-active')],
          messages: [messageRow('m1')],
        })
      )
    ).rejects.toMatchObject({ name: 'SessionRowStoreError', operation: 'write-rows' })

    const publish = statementsOf(2)
    expect(publish).toContain('DELETE FROM session_threads WHERE session_id = ?')
    expect(publish).toContain('DELETE FROM session_messages WHERE session_id = ?')
    expect(mockDatabase.executeSet.mock.calls[2][1]).toBe(true)
  })

  it('guards a local diff with its expected revision in the publish transaction', async () => {
    const store = realBridge()
    const initial = projectRowFixture(
      snapshot({ sessionId: 'session-1', threads: [threadRow('thread-active')], messages: [] }, 3)
    )
    await store.writeRows(initial)
    mockDatabase.executeSet.mockClear()
    await store.applyDiff(
      { sessionId: 'session-1', threads: { upsert: [], delete: [] }, messages: { upsert: [], delete: [] } },
      { ...initial, revision: 4 },
      3
    )
    const statements = mockDatabase.executeSet.mock.calls.flatMap(
      ([batch]) => batch as Array<{ statement: string; values: unknown[] }>
    )
    expect(statements.find((row) => row.statement.includes('session_row_revision_guard'))?.values).toEqual([
      'session-1',
      3,
    ])
    expect(await store.getRevision('session-1')).toBe(4)
  })

  it('guards a conditional delete and removes every row in one publish transaction', async () => {
    const store = new SQLiteSessionRowStore()

    await store.deleteRows('session-1', 3)

    expect(mockDatabase.executeSet).toHaveBeenCalledTimes(1)
    expect(mockDatabase.executeSet.mock.calls[0][1]).toBe(true)
    expect(statementsOf(0)).toEqual([
      expect.stringContaining('session_row_revision_guard'),
      expect.stringContaining('revision >= ?'),
      expect.stringContaining('UPDATE session_row_heads SET revision = revision + 1'),
      'DELETE FROM session_threads WHERE session_id = ?',
      'DELETE FROM session_messages WHERE session_id = ?',
      expect.stringContaining('DELETE FROM session_text_tokens'),
      // The session resource library is removed in the same transaction.
      'DELETE FROM session_resources WHERE session_id=?',
      'DELETE FROM session_resource_library_state WHERE session_id=?',
      expect.stringContaining('INSERT OR REPLACE INTO session_row_delete_receipts'),
    ])
  })

  it('reports a conditional delete conflict when the committed revision advanced', async () => {
    const store = new SQLiteSessionRowStore()
    await store.initialize()
    mockDatabase.query.mockClear()
    mockDatabase.executeSet.mockRejectedValueOnce(new Error('revision guard rejected the delete'))
    mockDatabase.query.mockResolvedValueOnce({ values: [] }).mockResolvedValueOnce({ values: [{ commit_revision: 4 }] })

    await expect(store.deleteRows('session-1', 3)).rejects.toMatchObject({
      name: 'SessionRowConflictError',
      expectedRevision: 3,
      actualRevision: 4,
    })
  })

  it('does not mistake a missing target for an uncertain committed delete', async () => {
    const store = new SQLiteSessionRowStore()
    await store.initialize()
    mockDatabase.query.mockClear()
    mockDatabase.executeSet.mockRejectedValueOnce(new Error('revision guard rejected the delete'))
    mockDatabase.query.mockResolvedValueOnce({ values: [] }).mockResolvedValueOnce({ values: [] })

    await expect(store.deleteRows('missing', 3)).rejects.toMatchObject({
      name: 'SessionRowConflictError',
      expectedRevision: 3,
      actualRevision: null,
    })
  })

  it('accepts an uncertain delete only when its receipt was committed', async () => {
    const store = new SQLiteSessionRowStore()
    await store.initialize()
    mockDatabase.query.mockClear()
    mockDatabase.executeSet.mockRejectedValueOnce(new Error('bridge response was lost'))
    mockDatabase.query.mockImplementationOnce((_sql, params: unknown[]) =>
      Promise.resolve({ values: [{ mutation_id: params[1] }] })
    )

    await expect(store.deleteRows('session-1', 3)).resolves.toBeUndefined()
    expect(mockDatabase.query).toHaveBeenCalledTimes(1)
  })

  it('scans message references by status without selecting the payload column', async () => {
    const store = new SQLiteSessionRowStore()
    await store.initialize()
    mockDatabase.query.mockClear()
    mockDatabase.query.mockResolvedValueOnce({
      values: [{ session_id: 'session-1', thread_id: 'thread-active', message_id: 'm2' }],
    })

    await expect(store.findMessagesByStatus('generating')).resolves.toEqual([
      { sessionId: 'session-1', threadId: 'thread-active', messageId: 'm2' },
    ])

    const [sql, params] = mockDatabase.query.mock.calls[0]
    expect(sql).not.toContain('message_json')
    expect(params).toEqual(['generating'])
  })

  it('maps stored rows back and leaves an absent prompt context snapshot absent', async () => {
    const store = realBridge()
    const initial = projectRowFixture(
      snapshot({ sessionId: 'session-1', threads: [threadRow('thread-active')], messages: [messageRow('m1')] })
    )
    await store.writeRows(initial)
    const restored = await store.readSnapshot('session-1')
    expect(restored).toMatchObject(JSON.parse(JSON.stringify(initial)))
    expect(restored?.rows.threads[0]).not.toHaveProperty('sessionPromptContextSnapshot')
  })

  it('reads an empty session back as null', async () => {
    const store = new SQLiteSessionRowStore()
    mockDatabase.query
      .mockResolvedValueOnce({ values: [] })
      .mockResolvedValueOnce({ values: [] })
      .mockResolvedValueOnce({ values: [] })
      .mockResolvedValueOnce({ values: [] })
      .mockResolvedValueOnce({ values: [] })

    await expect(store.readSnapshot('missing')).resolves.toBeNull()
    await expect(store.hasRows('missing')).resolves.toBe(false)
  })

  it('runs REINDEX once and retries publish using staged rows when publish hits SQLITE_CORRUPT', async () => {
    const store = new SQLiteSessionRowStore()
    await store.initialize()
    mockDatabase.execute.mockClear()
    mockDatabase.executeSet.mockClear()
    mockDatabase.query.mockClear()
    mockLogger.warn.mockClear()
    mockLogger.info.mockClear()
    mockLogger.error.mockClear()

    const corruptError = new Error(
      'ExecuteSet: Failed in execSet : Error: prepareSQL step failed rc: 11 message: database disk image is malformed'
    )
    mockDatabase.executeSet
      .mockResolvedValueOnce({ changes: { changes: 1 } })
      .mockResolvedValueOnce({ changes: { changes: 1 } })
      .mockRejectedValueOnce(corruptError)
      .mockResolvedValueOnce({ changes: { changes: 1 } })
    mockDatabase.query.mockResolvedValueOnce({ values: [] })

    await expect(
      store.writeRows(
        snapshot({
          sessionId: 'session-1',
          threads: [threadRow('thread-active')],
          messages: [messageRow('m1')],
        }),
        null
      )
    ).resolves.toBeUndefined()

    expect(mockDatabase.execute).toHaveBeenCalledTimes(1)
    expect(mockDatabase.execute).toHaveBeenCalledWith('REINDEX;', false)
    expect(mockDatabase.executeSet).toHaveBeenCalledTimes(4)
    expect(statementsOf(3)).toEqual(statementsOf(2))
    expect(mockLogger.warn).toHaveBeenCalledWith(
      'SQLite session row store corruption detected; attempting REINDEX',
      expect.objectContaining({
        stage: 'publish',
        mode: 'replace',
        sessionId: 'session-1',
        sqliteCode: 11,
      })
    )
    expect(mockLogger.info).toHaveBeenCalledWith(
      'SQLite session row store REINDEX completed',
      expect.objectContaining({ stage: 'publish', mode: 'replace', sessionId: 'session-1' })
    )
  })

  it('runs REINDEX once and retries a read query when SQLITE_CORRUPT occurs', async () => {
    const store = new SQLiteSessionRowStore()
    await store.initialize()
    mockDatabase.execute.mockClear()
    mockDatabase.query.mockClear()

    mockDatabase.query
      .mockRejectedValueOnce(
        new Error(
          'Query: Failed in selectSQL : Error: querySQL prepare failed rc: 11 message: database disk image is malformed'
        )
      )
      .mockResolvedValueOnce({ values: [] })

    await expect(store.getRevision('session-1')).resolves.toBeNull()
    expect(mockDatabase.execute).toHaveBeenCalledTimes(1)
    expect(mockDatabase.execute).toHaveBeenCalledWith('REINDEX;', false)
    expect(mockDatabase.query).toHaveBeenCalledTimes(2)
  })

  it('attempts REINDEX at most once per store instance and logs structured failure details without user content', async () => {
    const store = new SQLiteSessionRowStore()
    await store.initialize()
    mockDatabase.execute.mockClear()
    mockDatabase.executeSet.mockClear()
    mockDatabase.query.mockClear()
    mockLogger.warn.mockClear()
    mockLogger.error.mockClear()

    const corruptError = new Error(
      'ExecuteSet: Failed in execSet : Error: prepareSQL step failed rc: 11 message: database disk image is malformed'
    )
    mockDatabase.executeSet
      .mockResolvedValueOnce({ changes: { changes: 1 } })
      .mockResolvedValueOnce({ changes: { changes: 1 } })
      .mockRejectedValueOnce(corruptError)
      .mockRejectedValueOnce(corruptError)
      .mockResolvedValueOnce({ changes: { changes: 1 } })
    mockDatabase.query.mockResolvedValue({ values: [] })

    await expect(
      store.writeRows(
        snapshot({
          sessionId: 'session-1',
          threads: [threadRow('thread-active')],
          messages: [
            messageRow('m1', {
              message: { id: 'm1', role: 'user', contentParts: [{ type: 'text', text: 'super-secret-user-message' }] },
            }),
          ],
        }),
        null
      )
    ).rejects.toMatchObject({ name: 'SessionRowStoreError', operation: 'write-rows', sessionId: 'session-1' })

    expect(mockDatabase.execute).toHaveBeenCalledTimes(1)
    expect(mockDatabase.execute).toHaveBeenCalledWith('REINDEX;', false)
    expect(mockLogger.error).toHaveBeenCalledWith(
      'SQLite session row store operation failed',
      expect.objectContaining({
        stage: 'publish:after-reindex',
        mode: 'replace',
        sessionId: 'session-1',
        sqliteCode: 11,
      })
    )
    expect(JSON.stringify(mockLogger.error.mock.calls)).not.toContain('super-secret-user-message')

    mockDatabase.query.mockRejectedValueOnce(corruptError)
    await expect(store.getRevision('session-1')).rejects.toMatchObject({
      name: 'SessionRowStoreError',
      operation: 'get-revision',
    })
    expect(mockDatabase.execute).toHaveBeenCalledTimes(1)
  })

  it('does not run REINDEX for non-corruption errors and does not log expected revision conflicts', async () => {
    const store = new SQLiteSessionRowStore()
    await store.initialize()
    mockDatabase.execute.mockClear()
    mockDatabase.executeSet.mockClear()
    mockDatabase.query.mockClear()
    mockLogger.warn.mockClear()
    mockLogger.error.mockClear()

    mockDatabase.query.mockRejectedValueOnce(
      new Error('Query: Failed in selectSQL : Error: rc: 13 message: database or disk is full')
    )
    await expect(store.getRevision('session-1')).rejects.toMatchObject({
      name: 'SessionRowStoreError',
      operation: 'get-revision',
    })
    expect(mockDatabase.execute).not.toHaveBeenCalled()
    expect(mockLogger.error).toHaveBeenCalledWith(
      'SQLite session row store operation failed',
      expect.objectContaining({ stage: 'query', sqliteCode: 13 })
    )

    mockLogger.error.mockClear()
    mockDatabase.executeSet.mockRejectedValueOnce(new Error('revision guard rejected the delete'))
    mockDatabase.query.mockResolvedValueOnce({ values: [] }).mockResolvedValueOnce({ values: [{ commit_revision: 4 }] })
    await expect(store.deleteRows('session-1', 3)).rejects.toMatchObject({
      name: 'SessionRowConflictError',
      expectedRevision: 3,
      actualRevision: 4,
    })
    expect(mockDatabase.execute).not.toHaveBeenCalled()
    expect(mockLogger.error).not.toHaveBeenCalled()
  })
})

function projectRowFixture(...args: Parameters<typeof projectFactsFixture>) {
  return storageRowFixture(projectFactsFixture(...args))
}
