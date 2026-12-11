import 'fake-indexeddb/auto'
import { IDBDatabase, IDBFactory, IDBIndex, IDBObjectStore } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { contextSnapshot } from '../../../../packages/chatbox-core/src/persistence/session-context-read.test-support'
import {
  testTokenCache,
  tokenCacheKey,
} from '../../../../packages/chatbox-core/src/ports/testing/session-token-cache-contract'
import { IndexedDBSessionRowStore, SESSION_ROW_MESSAGE_STORE } from '../SessionRowStorage'

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
})
afterEach(() => vi.restoreAllMocks())
it('reads and accepts counts from thin projections while payload updates invalidate them', async () => {
  const store = new IndexedDBSessionRowStore()
  await testTokenCache(store)
  const get = vi.spyOn(IDBObjectStore.prototype, 'get')
  await store.readTokenCache({
    sessionId: 'transcript',
    messageIds: ['active-2'],
    expectedRevision: 3,
    cacheKey: 'history-breakdown-v1:default:0:0',
  })
  expect(get.mock.instances.map((objectStore) => (objectStore as IDBObjectStore).name)).not.toContain(
    SESSION_ROW_MESSAGE_STORE
  )
  expect(get.mock.instances.map((objectStore) => (objectStore as IDBObjectStore).name)).not.toContain('payloads')
  store.close()
})

it.each([1, 16, 17, 100])('persists a batch of %i token counts across database reopen', async (count) => {
  const store = new IndexedDBSessionRowStore()
  const snapshot = contextSnapshot({
    id: 'batch',
    type: 'chat',
    name: 'Batch',
    messages: Array.from({ length: count }, (_, index) => ({
      id: `message-${index}`,
      role: 'user',
      contentParts: [{ type: 'text', text: `Message ${index}` }],
    })),
  })
  await store.writeRows(snapshot)
  const request = {
    sessionId: 'batch',
    messageIds: snapshot.rows.messages.map((row) => row.messageId),
    expectedRevision: 1,
    cacheKey: tokenCacheKey,
  }
  const initial = await store.readTokenCache(request)
  expect(initial?.entries).toHaveLength(count)
  const value = { text: 12, attachments: 0, toolCalls: 0, approximate: false }
  const results = initial!.entries.map((identity) => ({ identity, cacheKey: tokenCacheKey, value }))
  try {
    await expect(
      store.acceptTokenCache(Array.from({ length: 101 }, (_, index) => results[index % count]))
    ).rejects.toThrow('Token cache write exceeds page size')
    expect((await store.readTokenCache(request))?.entries.every((entry) => entry.value === undefined)).toBe(true)
    await store.acceptTokenCache(results)
    store.close()
    const reopened = await store.readTokenCache(request)
    expect(reopened?.entries).toHaveLength(count)
    expect(reopened?.entries.map((entry) => entry.value)).toEqual(Array.from({ length: count }, () => value))
  } finally {
    store.close()
  }
})

it('issues every metadata and cache read of a token page before the first one completes', async () => {
  const store = new IndexedDBSessionRowStore()
  const snapshot = contextSnapshot({
    id: 'concurrent',
    type: 'chat',
    name: 'Concurrent',
    messages: Array.from({ length: 100 }, (_, index) => ({
      id: `message-${index}`,
      role: 'user',
      contentParts: [{ type: 'text', text: `Message ${index}` }],
    })),
  })
  await store.writeRows(snapshot)
  const request = {
    sessionId: 'concurrent',
    messageIds: snapshot.rows.messages.map((row) => row.messageId),
    expectedRevision: 1,
    cacheKey: tokenCacheKey,
  }
  const issuedBeforeFirstResult: number[] = []
  const trackIndexReads = () => {
    const original = IDBIndex.prototype.get
    let issued = 0
    return vi.spyOn(IDBIndex.prototype, 'get').mockImplementation(function (this: IDBIndex, key) {
      issued += 1
      const read = original.call(this, key)
      if (issued === 1) read.addEventListener('success', () => issuedBeforeFirstResult.push(issued))
      return read
    })
  }
  try {
    const initial = await store.readTokenCache(request)
    const value = { text: 12, attachments: 0, toolCalls: 0, approximate: false }
    trackIndexReads()
    await store.readTokenCache(request)
    await store.acceptTokenCache(initial!.entries.map((identity) => ({ identity, cacheKey: tokenCacheKey, value })))
    expect(issuedBeforeFirstResult).toEqual([100])
    expect((await store.readTokenCache(request))?.entries.every((entry) => entry.value?.text === 12)).toBe(true)
  } finally {
    store.close()
  }
})

it('keeps known token pages off read-write locks on transcript stores', async () => {
  const store = new IndexedDBSessionRowStore()
  const snapshot = contextSnapshot({
    id: 'locks',
    type: 'chat',
    name: 'Locks',
    messages: Array.from({ length: 4 }, (_, index) => ({
      id: `message-${index}`,
      role: 'user',
      contentParts: [{ type: 'text', text: `Message ${index}` }],
    })),
  })
  await store.writeRows(snapshot)
  const request = {
    sessionId: 'locks',
    messageIds: snapshot.rows.messages.map((row) => row.messageId),
    expectedRevision: 1,
    cacheKey: tokenCacheKey,
  }
  const initial = await store.readTokenCache(request)
  const transactions = vi.spyOn(IDBDatabase.prototype, 'transaction')
  const value = { text: 3, attachments: 0, toolCalls: 0, approximate: false }
  await store.acceptTokenCache(initial!.entries.map((identity) => ({ identity, cacheKey: tokenCacheKey, value })))
  const cached = await store.readTokenCache(request)
  expect(cached?.entries.map((entry) => entry.value)).toEqual(Array.from({ length: 4 }, () => value))
  const writers = transactions.mock.calls.filter(([, mode]) => mode === 'readwrite').map(([stores]) => [stores].flat())
  expect(writers).toEqual([['tokenCache']])
  store.close()
})
