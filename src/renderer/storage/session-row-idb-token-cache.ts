import type { TranscriptMessageMetadata } from '@chatbox/core/persistence'
import {
  SESSION_TOKEN_PAGE_MESSAGES,
  type SessionRowCommit,
  SessionRowConflictError,
  type SessionTokenCachedValue,
  type SessionTokenCacheEntry,
  type SessionTokenCacheRequest,
  type SessionTokenCacheResult,
  validateTokenCacheRequest,
  validTokenCachedValue,
  validTokenCacheResult,
} from '@chatbox/core/ports'
import { v4 as uuid } from 'uuid'
import { SESSION_ROW_THREAD_STORE, SESSION_ROW_TOKEN_CACHE_STORE } from './session-row-idb-records'
import { readTranscriptCommit } from './session-row-idb-transcript'
import { encodeTreeMetadata, MESSAGE_TREE, readTreeMessage } from './session-row-idb-tree'

interface StoredTokenValue {
  sessionId: string
  messageId: string
  cacheKey: string
  payloadId: string
  value: SessionTokenCachedValue
}
const get = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
async function transaction<T>(
  db: IDBDatabase,
  action: (tx: IDBTransaction) => Promise<T>,
  mode: IDBTransactionMode = 'readwrite',
  stores: string[] = [SESSION_ROW_THREAD_STORE, MESSAGE_TREE, SESSION_ROW_TOKEN_CACHE_STORE]
): Promise<T> {
  const tx = db.transaction(stores, mode)
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error('Token cache transaction aborted'))
  })
  try {
    const value = await action(tx)
    await done
    return value
  } catch (error) {
    try {
      tx.abort()
    } catch {}
    await done.catch(() => {})
    throw error
  }
}
async function readTokenCachePage(
  tx: IDBTransaction,
  request: SessionTokenCacheRequest,
  assignPayloadIds: boolean
): Promise<(SessionRowCommit & { entries: SessionTokenCacheEntry[] }) | null> {
  const commit = await readTranscriptCommit(tx, request.sessionId)
  if (commit?.revision !== request.expectedRevision)
    throw new SessionRowConflictError(request.sessionId, request.expectedRevision, commit?.revision ?? null)
  const metadata = tx.objectStore(MESSAGE_TREE)
  const cache = tx.objectStore(SESSION_ROW_TOKEN_CACHE_STORE)
  const messageIds = [...new Set(request.messageIds)]
  const [rows, cachedValues] = await Promise.all([
    Promise.all(messageIds.map((messageId) => readTreeMessage(tx, request.sessionId, messageId))),
    Promise.all(
      messageIds.map((messageId) =>
        get<StoredTokenValue | undefined>(cache.get([request.sessionId, messageId, request.cacheKey]))
      )
    ),
  ])
  if (!assignPayloadIds && rows.some((row) => row && !row.tokenPayloadId)) return null
  const payloadIdWrites: Promise<IDBValidKey>[] = []
  const entries: SessionTokenCacheEntry[] = []
  for (const [index, messageId] of messageIds.entries()) {
    const row = rows[index]
    if (!row) continue
    if (!row.tokenPayloadId) {
      row.tokenPayloadId = uuid()
      payloadIdWrites.push(get(metadata.put(encodeTreeMetadata(row))))
    }
    const cached = cachedValues[index]
    entries.push({
      sessionId: request.sessionId,
      messageId,
      payloadId: row.tokenPayloadId,
      payloadBytes: row.payloadBytes,
      ...(cached?.payloadId === row.tokenPayloadId && validTokenCachedValue(cached.value)
        ? { value: cached.value }
        : {}),
    })
  }
  await Promise.all(payloadIdWrites)
  return { ...commit, entries }
}
export async function readIndexedDBTokenCache(db: IDBDatabase, request: SessionTokenCacheRequest) {
  validateTokenCacheRequest(request)
  const known = await transaction(db, (tx) => readTokenCachePage(tx, request, false), 'readonly')
  if (known) return known
  return transaction(db, async (tx) => (await readTokenCachePage(tx, request, true))!)
}
export async function acceptIndexedDBTokenCache(
  db: IDBDatabase,
  results: readonly SessionTokenCacheResult[]
): Promise<void> {
  if (results.length > SESSION_TOKEN_PAGE_MESSAGES) throw new Error('Token cache write exceeds page size')
  const valid = results.filter(validTokenCacheResult)
  if (!valid.length) return
  const rows = await transaction(
    db,
    (tx) => Promise.all(valid.map(({ identity }) => readTreeMessage(tx, identity.sessionId, identity.messageId))),
    'readonly',
    [MESSAGE_TREE]
  )
  const current = valid.filter((result, index) => rows[index]?.tokenPayloadId === result.identity.payloadId)
  if (!current.length) return
  await transaction(
    db,
    async (tx) => {
      const cache = tx.objectStore(SESSION_ROW_TOKEN_CACHE_STORE)
      const priors = await Promise.all(
        current.map(({ identity, cacheKey }) =>
          get<StoredTokenValue | undefined>(cache.get([identity.sessionId, identity.messageId, cacheKey]))
        )
      )
      const writes: Promise<IDBValidKey>[] = []
      const written = new Map<string, StoredTokenValue>()
      for (const [index, { identity, cacheKey, value }] of current.entries()) {
        const key = JSON.stringify([identity.sessionId, identity.messageId, cacheKey])
        const prior = written.get(key) ?? priors[index]
        if (prior?.payloadId === identity.payloadId && !prior.value.approximate && value.approximate) continue
        const stored: StoredTokenValue = {
          sessionId: identity.sessionId,
          messageId: identity.messageId,
          payloadId: identity.payloadId,
          cacheKey,
          value,
        }
        written.set(key, stored)
        writes.push(get(cache.put(stored)))
      }
      await Promise.all(writes)
    },
    'readwrite',
    [SESSION_ROW_TOKEN_CACHE_STORE]
  )
}
