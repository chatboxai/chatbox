import 'fake-indexeddb/auto'
import { afterEach } from 'vitest'
import { describeSessionContextWindowContract } from '../../../../packages/chatbox-core/src/ports/testing/session-context-window-contract'
import { IndexedDBSessionRowStore } from '../SessionRowStorage'
import { SESSION_ROW_DB_NAME } from '../session-row-idb-records'

/** IndexedDB requests issued by any store, so tests can see whether a read walks the path. */
let requests = 0
for (const prototype of [IDBObjectStore.prototype, IDBIndex.prototype] as unknown as Array<Record<string, unknown>>)
  for (const method of ['get', 'getAll', 'getAllKeys', 'getKey', 'openCursor', 'openKeyCursor', 'count']) {
    const original = prototype[method] as ((...args: unknown[]) => unknown) | undefined
    if (!original) continue
    prototype[method] = function (this: unknown, ...args: unknown[]) {
      requests++
      return original.apply(this, args)
    }
  }

const stores: IndexedDBSessionRowStore[] = []
afterEach(async () => {
  while (stores.length) stores.pop()?.close()
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(SESSION_ROW_DB_NAME)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
  })
})

describeSessionContextWindowContract('IndexedDB', async () => {
  // Each harness starts from an empty database, as separate devices would.
  while (stores.length) stores.pop()?.close()
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(SESSION_ROW_DB_NAME)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
  })
  const store = new IndexedDBSessionRowStore()
  stores.push(store)
  return { rows: store, residentGraph: true, storageReads: () => requests }
})
