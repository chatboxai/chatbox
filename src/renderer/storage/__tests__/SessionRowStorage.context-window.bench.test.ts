import 'fake-indexeddb/auto'
import { it } from 'vitest'
import { runContextWindowBenchmark } from '../../../../packages/chatbox-core/src/ports/testing/session-context-window-bench'
import { IndexedDBSessionRowStore } from '../SessionRowStorage'
import { SESSION_ROW_DB_NAME } from '../session-row-idb-records'

/** Opt-in: `CONTEXT_WINDOW_BENCH=/path/out.jsonl vitest run <this file>`. */
const output = process.env.CONTEXT_WINDOW_BENCH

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

it.runIf(output)('benchmarks context reads on IndexedDB (fake-indexeddb)', { timeout: 1_800_000 }, async () => {
  await runContextWindowBenchmark(
    {
      label: 'indexeddb (fake-indexeddb)',
      create: async () => {
        await new Promise<void>((resolve, reject) => {
          const request = indexedDB.deleteDatabase(SESSION_ROW_DB_NAME)
          request.onsuccess = () => resolve()
          request.onerror = () => reject(request.error)
        })
        return new IndexedDBSessionRowStore()
      },
      reopen: async (store) => {
        ;(store as IndexedDBSessionRowStore).close()
        return new IndexedDBSessionRowStore()
      },
      storageReads: () => requests,
    },
    output!
  )
})
