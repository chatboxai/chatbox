import 'fake-indexeddb/auto'
import type { SessionRowSnapshot, SessionStoredRow } from '@chatbox/core/ports'
import { prepareSessionRowsFixture, storageRowFixture } from '@chatbox/core/ports/testing/session-row-fixtures'
import { IDBCursor, IDBFactory, IDBIndex } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { IndexedDBSessionRowStore } from '../SessionRowStorage'

const opened: IndexedDBSessionRowStore[] = []
beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
})
afterEach(() => {
  vi.restoreAllMocks()
  for (const store of opened.splice(0)) store.close()
})

const MESSAGE_COUNT = 300

function longThread(): SessionRowSnapshot {
  const tree = prepareSessionRowsFixture({
    id: 'long-thread',
    name: 'Synthetic long thread',
    type: 'chat',
    messages: Array.from({ length: MESSAGE_COUNT }, (_, index) => ({
      id: `m${String(index).padStart(4, '0')}`,
      role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
      contentParts: [{ type: 'text' as const, text: `message ${index} ${'lorem ipsum '.repeat(4)}` }],
    })),
  })
  return storageRowFixture({
    record: tree.session,
    revision: 1,
    rows: { sessionId: tree.session.id, threads: tree.threads, messages: tree.messages },
  })
}

it('reads message rows in batches without a cursor step or metadata lookup per message', async () => {
  const store = new IndexedDBSessionRowStore()
  opened.push(store)
  const source = longThread()
  await store.writeRows(source)
  const continueCalls = vi.spyOn(IDBCursor.prototype, 'continue')
  const indexGets = vi.spyOn(IDBIndex.prototype, 'get')

  const rows: SessionStoredRow[] = []
  for await (const row of store.iterateRows({ sessionId: source.record.id, expectedRevision: source.revision }))
    rows.push(row)

  const messages = rows.flatMap((row) => (row.kind === 'message' ? [row.message] : []))
  expect(messages.map((row) => row.messageId)).toEqual(source.rows.messages.map((row) => row.messageId))
  expect(messages).toEqual(source.rows.messages)
  expect(indexGets).not.toHaveBeenCalled()
  expect(continueCalls.mock.calls.length).toBeLessThanOrEqual(source.rows.threads.length + 1)
})
