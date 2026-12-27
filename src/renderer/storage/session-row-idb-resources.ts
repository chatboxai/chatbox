import {
  isSessionResourceEntry,
  SESSION_RESOURCE_LIBRARY_FORMAT,
  type SessionResourceEntry,
  type SessionResourceLibraryRead,
} from '@chatbox/core/session/resource-library'

/**
 * Session resource library stores. Both are additive to the row database: older builds
 * ignore them, and their row publications advance the revision past the verified marker.
 */
export const SESSION_RESOURCE_STORE = 'sessionResources'
export const SESSION_RESOURCE_STATE_STORE = 'sessionResourceState'

interface StoredResource {
  sessionId: string
  resourceId: string
  entry: SessionResourceEntry
}

interface StoredResourceState {
  sessionId: string
  formatVersion: number
  verifiedRevision: number | null
}

const sessionRange = (sessionId: string) => IDBKeyRange.bound([sessionId], [sessionId, []])

function request<T>(value: IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    value.onsuccess = () => resolve(value.result as T)
    value.onerror = () => reject(value.error)
  })
}

/** Inserts absent entries; a library verified at `advance.from` follows the row commit to `advance.to`. */
export async function registerIndexedDBResources(
  tx: IDBTransaction,
  sessionId: string,
  entries: readonly SessionResourceEntry[],
  advance?: { from: number; to: number }
): Promise<void> {
  const resources = tx.objectStore(SESSION_RESOURCE_STORE)
  for (const entry of entries) {
    const existing = await request<number>(resources.count([sessionId, entry.id]))
    if (existing === 0) resources.put({ sessionId, resourceId: entry.id, entry } satisfies StoredResource)
  }
  if (!advance) return
  const states = tx.objectStore(SESSION_RESOURCE_STATE_STORE)
  const state = await request<StoredResourceState | undefined>(states.get([sessionId]))
  if (state?.formatVersion === SESSION_RESOURCE_LIBRARY_FORMAT && state.verifiedRevision === advance.from)
    states.put({ ...state, verifiedRevision: advance.to } satisfies StoredResourceState)
}

export function markIndexedDBResourcesVerified(tx: IDBTransaction, sessionId: string, revision: number): void {
  tx.objectStore(SESSION_RESOURCE_STATE_STORE).put({
    sessionId,
    formatVersion: SESSION_RESOURCE_LIBRARY_FORMAT,
    verifiedRevision: revision,
  } satisfies StoredResourceState)
}

/** Keeps registered entries; the next read verifies them against replaced rows. */
export function invalidateIndexedDBResources(tx: IDBTransaction, sessionId: string): void {
  tx.objectStore(SESSION_RESOURCE_STATE_STORE).delete([sessionId])
}

export function deleteIndexedDBResources(tx: IDBTransaction, sessionId: string): void {
  tx.objectStore(SESSION_RESOURCE_STORE).delete(sessionRange(sessionId))
  tx.objectStore(SESSION_RESOURCE_STATE_STORE).delete([sessionId])
}

export async function readIndexedDBResources(
  db: IDBDatabase,
  sessionId: string
): Promise<SessionResourceLibraryRead | null> {
  const tx = db.transaction([SESSION_RESOURCE_STORE, SESSION_RESOURCE_STATE_STORE], 'readonly')
  const [rows, state] = await Promise.all([
    request<StoredResource[]>(tx.objectStore(SESSION_RESOURCE_STORE).getAll(sessionRange(sessionId))),
    request<StoredResourceState | undefined>(tx.objectStore(SESSION_RESOURCE_STATE_STORE).get([sessionId])),
  ])
  const entries = rows.flatMap((row) =>
    row.sessionId === sessionId && isSessionResourceEntry(row.entry) && row.entry.id === row.resourceId
      ? [row.entry]
      : []
  )
  if (!state && entries.length === 0) return null
  return {
    formatVersion: state?.formatVersion ?? null,
    verifiedRevision: state?.verifiedRevision ?? null,
    entries,
  }
}
