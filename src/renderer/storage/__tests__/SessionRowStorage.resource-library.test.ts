import 'fake-indexeddb/auto'
import { afterEach, expect, it } from 'vitest'
import {
  describeSessionResourceLibraryCompatContract,
  withoutResourceLibrary,
} from '../../../../packages/chatbox-core/src/ports/testing/session-resource-library-compat-contract'
import { describeSessionResourceLibraryContract } from '../../../../packages/chatbox-core/src/ports/testing/session-resource-library-contract'
import { IndexedDBSessionRowStore } from '../SessionRowStorage'
import { SESSION_ROW_DB_NAME } from '../session-row-idb-records'

const stores: IndexedDBSessionRowStore[] = []
async function wipe() {
  while (stores.length) stores.pop()?.close()
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(SESSION_ROW_DB_NAME)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
  })
}
afterEach(wipe)

describeSessionResourceLibraryContract('IndexedDB', () => {
  const store = new IndexedDBSessionRowStore()
  stores.push(store)
  return store
})

it('upgrades a database created before the library stores and rebuilds from its rows', async () => {
  const { RowBackedSessionRepository, SessionRowWriteQueue } = await import('@chatbox/core/application/session')
  const { InMemorySessionRecordStore } = await import(
    '../../../../packages/chatbox-core/src/persistence/memory-session-record-store'
  )
  const { file, message } = await import(
    '../../../../packages/chatbox-core/src/ports/testing/session-resource-library-contract'
  )
  const repository = (rows: IndexedDBSessionRowStore) =>
    new RowBackedSessionRepository({
      records: new InMemorySessionRecordStore(),
      rows,
      writes: new SessionRowWriteQueue((_id, operation) => operation()),
    })
  const legacy = new IndexedDBSessionRowStore()
  stores.push(legacy)
  await repository(legacy).createSessionRows({ id: 's', name: 'S' }, [
    message('u0', 'user', { files: [file('old.txt', 'file:old')] }),
  ])
  legacy.close()
  // Reproduce a pre-upgrade database: same rows, no library stores.
  const version = await new Promise<number>((resolve, reject) => {
    const request = indexedDB.open(SESSION_ROW_DB_NAME)
    request.onsuccess = () => {
      const value = request.result.version
      request.result.close()
      resolve(value)
    }
    request.onerror = () => reject(request.error)
  })
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(SESSION_ROW_DB_NAME, version + 1)
    request.onupgradeneeded = () => {
      request.result.deleteObjectStore('sessionResources')
      request.result.deleteObjectStore('sessionResourceState')
    }
    request.onsuccess = () => {
      expect(Array.from(request.result.objectStoreNames)).not.toContain('sessionResources')
      request.result.close()
      resolve()
    }
    request.onerror = () => reject(request.error)
  })
  const upgraded = new IndexedDBSessionRowStore()
  stores.push(upgraded)
  const library = await repository(upgraded).readSessionResourceLibrary('s')
  expect(library?.fileResourceKeys).toEqual(['file:old'])
  expect((await upgraded.readSnapshot('s'))?.rows.messages.map((row) => row.messageId)).toEqual(['u0'])
})

/**
 * Old-build model over the same IndexedDB database: the base build issues no write to the
 * library stores (they are outside its schema). While `legacy` is set, every write to a library
 * store becomes a harmless real read, so transaction timing is unchanged. `crash` makes the
 * verified-marker write throw inside its transaction while entry writes still succeed.
 */
const LIBRARY_STORES = new Set(['sessionResources', 'sessionResourceState'])
const libraryWrites = { legacy: false, crash: false }
const originalObjectStore = IDBTransaction.prototype.objectStore
IDBTransaction.prototype.objectStore = function objectStore(this: IDBTransaction, name: string) {
  const store = originalObjectStore.call(this, name)
  if (!LIBRARY_STORES.has(name) || (!libraryWrites.legacy && !libraryWrites.crash)) return store
  if (!libraryWrites.legacy && name !== 'sessionResourceState') return store
  return new Proxy(store, {
    get(target, property) {
      if (property === 'put' || property === 'add' || property === 'delete' || property === 'clear') {
        if (libraryWrites.crash && name === 'sessionResourceState')
          return () => {
            throw new Error('injected library write failure')
          }
        return () => target.count()
      }
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}
afterEach(() => {
  libraryWrites.legacy = false
  libraryWrites.crash = false
})

// Each harness is one device: it starts from an empty database.
describeSessionResourceLibraryCompatContract('IndexedDB', async () => {
  await wipe()
  let current: IndexedDBSessionRowStore | undefined
  return {
    launch(build) {
      current?.close()
      libraryWrites.legacy = build === 'old'
      current = new IndexedDBSessionRowStore()
      stores.push(current)
      return Promise.resolve(build === 'old' ? withoutResourceLibrary(current) : current)
    },
    failLibraryWrites(enabled) {
      libraryWrites.crash = enabled
      return Promise.resolve()
    },
  }
})

it('an old build opens a database that has the library stores without an upgrade and keeps them', async () => {
  const { openSessionRowDatabase: openBase } = await import('./fixtures/session-row-idb-schema.base')
  const { RowBackedSessionRepository, SessionRowWriteQueue } = await import('@chatbox/core/application/session')
  const { InMemorySessionRecordStore } = await import(
    '../../../../packages/chatbox-core/src/persistence/memory-session-record-store'
  )
  const { file, message } = await import(
    '../../../../packages/chatbox-core/src/ports/testing/session-resource-library-contract'
  )
  const store = new IndexedDBSessionRowStore()
  stores.push(store)
  const repository = new RowBackedSessionRepository({
    records: new InMemorySessionRecordStore(),
    rows: store,
    writes: new SessionRowWriteQueue((_id, operation) => operation()),
  })
  await repository.createSessionRows({ id: 's', name: 'S' }, [
    message('u0', 'user', { files: [file('a.txt', 'file:a')] }),
  ])
  await repository.readSessionResourceLibrary('s')
  store.close()
  const versionBefore = await new Promise<number>((resolve, reject) => {
    const request = indexedDB.open(SESSION_ROW_DB_NAME)
    request.onsuccess = () => {
      resolve(request.result.version)
      request.result.close()
    }
    request.onerror = () => reject(request.error)
  })
  // The base opener (origin/main, identical in every 1.24.x release) probes without a version.
  const db = await openBase(
    SESSION_ROW_DB_NAME,
    () => true,
    () => undefined
  )
  expect(db.version).toBe(versionBefore)
  expect(Array.from(db.objectStoreNames)).toEqual(expect.arrayContaining(['sessionResources', 'sessionResourceState']))
  db.close()
  const reopened = new IndexedDBSessionRowStore()
  stores.push(reopened)
  expect((await reopened.readResourceLibrary('s'))?.entries.map((entry) => entry.storageKey)).toEqual(['file:a'])
})
