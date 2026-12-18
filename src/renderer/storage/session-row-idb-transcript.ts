import {
  assertTranscriptRevision,
  readBranchMessagesPage,
  readTranscriptPage,
  type SessionTranscriptReader,
  type ThreadLink,
  type TranscriptMessageMetadata,
  transcriptThread,
  validateBranchMessagesRequest,
  validateTranscriptRequest,
} from '@chatbox/core/persistence'
import type {
  SessionBranchMessagesRequest,
  SessionRowCommit,
  SessionThreadRead,
  SessionThreadRequest,
  SessionTranscriptPage,
  SessionTranscriptRequest,
  SessionTranscriptThread,
} from '@chatbox/core/ports'
import { SessionRowConflictError } from '@chatbox/core/ports'
import type { MessageRow, ThreadRow } from '@chatbox/core/session/session-tree'
import { loadTreeLinks, treeLinksCache } from './session-row-idb-links'
import { readStoredMessage, type StoredMessageRow } from './session-row-idb-messages'
import {
  isRevisionHeadRow,
  REVISION_HEAD_THREAD_ID,
  type RevisionHeadRow,
  ROW_STORES,
  SESSION_ROW_MESSAGE_STORE,
  SESSION_ROW_THREAD_STORE,
  THREAD_ORDER_INDEX,
} from './session-row-idb-records'
import { MESSAGE_TREE, readTreeMessage, type TreeMetadata } from './session-row-idb-tree'

export function requestValue<T>(request: IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result as T)
    request.onerror = () => reject(request.error)
  })
}

function firstNonemptyThread(
  index: IDBIndex,
  range: IDBKeyRange,
  direction: IDBCursorDirection
): Promise<SessionTranscriptThread | null> {
  return new Promise((resolve, reject) => {
    const request = index.openCursor(range, direction)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) return resolve(null)
      const row = cursor.value as ThreadRow
      if (row.rootMessageId !== null) return resolve(transcriptThread(row))
      cursor.continue()
    }
  })
}

async function readRevision(tx: IDBTransaction, sessionId: string): Promise<number | null> {
  const head = await requestValue<RevisionHeadRow | undefined>(
    tx.objectStore(SESSION_ROW_THREAD_STORE).get([sessionId, REVISION_HEAD_THREAD_ID])
  )
  return head?.commitRevision ?? null
}

export async function readTranscriptCommit(tx: IDBTransaction, sessionId: string): Promise<SessionRowCommit | null> {
  const head = await requestValue<RevisionHeadRow | undefined>(
    tx.objectStore(SESSION_ROW_THREAD_STORE).get([sessionId, REVISION_HEAD_THREAD_ID])
  )
  if (head?.sessionRecord) {
    if (
      !Number.isSafeInteger(head.commitRevision) ||
      head.commitRevision < 1 ||
      head.sessionRecord.id !== sessionId ||
      typeof head.sessionRecord.activeThreadId !== 'string' ||
      !head.sessionRecord.activeThreadId
    )
      throw new Error('Transcript commit metadata is inconsistent')
    return { record: head.sessionRecord, revision: head.commitRevision }
  }
  return null
}

function reader(tx: IDBTransaction, sessionId: string, revision: number): SessionTranscriptReader {
  const threads = tx.objectStore(SESSION_ROW_THREAD_STORE)
  return {
    thread: async (id) => {
      const row = await requestValue<ThreadRow | RevisionHeadRow | undefined>(threads.get([sessionId, id]))
      return row && !isRevisionHeadRow(row) ? transcriptThread(row) : null
    },
    adjacent: async (thread, direction) => {
      const index = threads.index(THREAD_ORDER_INDEX)
      const activeRange = IDBKeyRange.bound([sessionId, -1], [sessionId, -1, []])
      if (direction === 'after' && thread?.threadOrder === -1) return null
      if (direction === 'before' && !thread) {
        const active = await firstNonemptyThread(index, activeRange, 'next')
        if (active) return active
      }
      const lower = [sessionId, 0]
      const upper = [sessionId, []]
      const key = thread && thread.threadOrder >= 0 ? [sessionId, thread.threadOrder, thread.threadId] : null
      const range =
        direction === 'after'
          ? IDBKeyRange.bound(key ?? lower, upper, key !== null, false)
          : IDBKeyRange.bound(lower, key ?? upper, false, key !== null)
      const history = await firstNonemptyThread(index, range, direction === 'after' ? 'next' : 'prev')
      return history ?? (direction === 'after' ? firstNonemptyThread(index, activeRange, 'next') : null)
    },
    isOnPath: async (row) => {
      const revision = await readRevision(tx, sessionId)
      const graph = await loadTreeLinks(tx, sessionId, row.threadId, revision ?? 0)
      const thread = await requestValue<ThreadRow | undefined>(
        tx.objectStore(SESSION_ROW_THREAD_STORE).get([sessionId, row.threadId])
      )
      return Boolean(thread && graph.isOnPath(row.messageId, thread.rootMessageId))
    },
    message: async (id) => await readTreeMessage(tx, sessionId, id),
    messagePath: async (threadId, messageId, direction, budget) => {
      const links = treeLinksCache(tx.db).peek(sessionId, threadId, revision)
      const ids: string[] = []
      for (let id: string | null = messageId; id !== null && ids.length < budget.limit; ) {
        ids.push(id)
        const link: ThreadLink | null | undefined = links?.get(id)
        if (!link) break
        id = direction === 'before' ? link.parentMessageId : link.activeChildId
      }
      const rows = await Promise.all(ids.map((id) => readTreeMessage(tx, sessionId, id)))
      const path: TreeMetadata[] = []
      for (const [index, row] of rows.entries()) {
        if (!row || row.messageId !== ids[index]) break
        path.push(row)
        if ((direction === 'before' ? row.parentMessageId : row.activeChildId) !== ids[index + 1]) break
      }
      return path
    },
    // Queue every read at once; awaiting each request serially costs a task hop per message.
    payloads: (ids) =>
      Promise.all(
        ids.map(async (id) => {
          const row = await requestValue<StoredMessageRow | undefined>(
            tx.objectStore(SESSION_ROW_MESSAGE_STORE).get([sessionId, id])
          )
          if (!row) throw new Error('Transcript payload is missing')
          return new Promise<MessageRow>((resolve, reject) => readStoredMessage(tx, row, resolve, reject))
        })
      ),
  }
}

export async function readTranscriptTransaction<T>(
  db: IDBDatabase,
  work: (tx: IDBTransaction) => Promise<T>,
  mode: IDBTransactionMode = 'readonly'
): Promise<T> {
  const tx = db.transaction(ROW_STORES, mode)
  let result: T
  let failure: unknown
  const completed = new Promise<T>((resolve, reject) => {
    tx.oncomplete = () => resolve(result)
    tx.onabort = tx.onerror = () => reject(failure ?? tx.error)
  })
  work(tx)
    .then((value) => {
      result = value
    })
    .catch((error) => {
      failure = error
      tx.abort()
    })
  return completed
}

export function readIndexedDBCommit(db: IDBDatabase, sessionId: string): Promise<SessionRowCommit | null> {
  return readTranscriptTransaction(db, (tx) => readTranscriptCommit(tx, sessionId))
}

export function readIndexedDBThread(db: IDBDatabase, request: SessionThreadRequest): Promise<SessionThreadRead | null> {
  return readTranscriptTransaction(db, async (tx) => {
    const commit = await readTranscriptCommit(tx, request.sessionId)
    const revision = commit?.revision ?? (await readRevision(tx, request.sessionId))
    if (request.expectedRevision !== undefined && request.expectedRevision !== revision)
      throw new SessionRowConflictError(request.sessionId, request.expectedRevision, revision)
    if (!commit) return null
    const thread = await reader(tx, request.sessionId, commit.revision).thread(
      request.threadId ?? commit.record.activeThreadId
    )
    return thread ? { ...commit, thread } : null
  })
}

export function readIndexedDBTranscript(
  db: IDBDatabase,
  request: SessionTranscriptRequest
): Promise<SessionTranscriptPage | null> {
  validateTranscriptRequest(request)
  return readTranscriptTransaction(db, async (tx) => {
    const commit = await readTranscriptCommit(tx, request.sessionId)
    assertTranscriptRevision(request, commit?.revision ?? (await readRevision(tx, request.sessionId)))
    return commit ? readTranscriptPage(request, commit, reader(tx, request.sessionId, commit.revision)) : null
  })
}

export function readIndexedDBBranch(db: IDBDatabase, request: SessionBranchMessagesRequest) {
  validateBranchMessagesRequest(request)
  return readTranscriptTransaction(db, async (tx) => {
    const commit = await readTranscriptCommit(tx, request.sessionId)
    const expected = request.expectedRevision ?? request.cursor?.revision
    const revision = commit?.revision ?? (await readRevision(tx, request.sessionId))
    if (expected !== undefined && expected !== revision)
      throw new SessionRowConflictError(request.sessionId, expected, revision)
    return commit ? readBranchMessagesPage(request, commit, reader(tx, request.sessionId, commit.revision)) : null
  })
}
