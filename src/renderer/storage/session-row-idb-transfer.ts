import {
  type SessionRowCommit,
  SessionRowConflictError,
  type SessionRowIterationRequest,
  type SessionRowWriter,
  type SessionStoredRow,
} from '@chatbox/core/ports'
import type { MessageRow, ThreadRow } from '@chatbox/core/session/session-tree'
import { deriveMessageFacts } from '@chatbox/core/session/session-tree'
import { throwIfAborted } from '@chatbox/core/utils/abort'
import { v4 as uuid } from 'uuid'
import {
  isRevisionHeadRow,
  SESSION_ROW_MESSAGE_STORE as MESSAGES,
  messageMetadata,
  REVISION_HEAD_THREAD_ID,
  type RevisionHeadRow,
  ROW_STORES,
  ROW_TRANSFER_STAGE,
  revisionHead,
  SESSION_ROW_TOKEN_CACHE_STORE,
  storedRevision,
  SESSION_ROW_THREAD_STORE as THREADS,
} from './session-row-idb-records'
import { invalidateIndexedDBResources } from './session-row-idb-resources'
import { decodeTreeMetadata, MESSAGE_TREE, putTranscriptMessage, type StoredTreeMetadata } from './session-row-idb-tree'

interface StageThread {
  stageId: string
  kind: 'thread'
  id: string
  value: ThreadRow
}
interface StageMessage {
  stageId: string
  kind: 'message'
  id: string
  value: MessageRow
  pathDepth?: number
}
type StageRow = StageThread | StageMessage
const sessionRange = (id: string) => IDBKeyRange.bound([id], [id, []])

export function requestValue<Value>(request: IDBRequest<Value>): Promise<Value> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export function transaction<Value>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  work: (tx: IDBTransaction) => Promise<Value>,
  stores: string[] = ROW_STORES
): Promise<Value> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode)
    let value: Value
    let finished = false
    let failure: unknown
    tx.oncomplete = () => (finished ? resolve(value) : reject(new Error('Row transfer transaction ended prematurely')))
    tx.onabort = tx.onerror = () => reject(failure ?? tx.error ?? new Error('Row transfer transaction failed'))
    work(tx).then(
      (result) => {
        value = result
        finished = true
      },
      (error: unknown) => {
        failure = error
        try {
          tx.abort()
        } catch {
          reject(error)
        }
      }
    )
  })
}

async function head(tx: IDBTransaction, sessionId: string): Promise<RevisionHeadRow | undefined> {
  return requestValue(tx.objectStore(THREADS).get([sessionId, REVISION_HEAD_THREAD_ID]))
}

function assertRevision(sessionId: string, expected: number | null, actual: number | null): void {
  if (expected !== actual) throw new SessionRowConflictError(sessionId, expected, actual)
}

const ITERATION_BATCH_ROWS = 128
const ITERATION_BATCH_BYTES = 512 * 1024
const UNKNOWN_PAYLOAD_BYTES = 512 * 1024

async function readMessageBatch(
  tx: IDBTransaction,
  sessionId: string,
  tree: IDBObjectStore,
  range: IDBKeyRange
): Promise<{ key: IDBValidKey; rows: SessionStoredRow[] } | null> {
  const [keys, entries] = await Promise.all([
    requestValue(tree.getAllKeys(range, ITERATION_BATCH_ROWS)),
    requestValue(tree.getAll(range, ITERATION_BATCH_ROWS) as IDBRequest<StoredTreeMetadata[]>),
  ])
  if (keys.length !== entries.length) throw new Error('Message tree changed during row iteration')
  if (entries.length === 0) return null
  let count = 0
  let bytes = 0
  while (count < entries.length && bytes < ITERATION_BATCH_BYTES)
    bytes += entries[count++].payloadBytes ?? UNKNOWN_PAYLOAD_BYTES
  const selected = entries.slice(0, count)
  const messages = tx.objectStore(MESSAGES)
  const bodies = await Promise.all(
    selected.map((entry) => requestValue<MessageRow | undefined>(messages.get([sessionId, entry.messageId])))
  )
  const rows = selected.map((entry, index): SessionStoredRow => {
    const stored = bodies[index]
    if (!stored) throw new Error('Message body is missing during row iteration')
    if (!stored.message || stored.message.id !== stored.messageId)
      throw new Error('Message body is missing or has an inconsistent identity')
    return { kind: 'message', message: { ...messageMetadata(decodeTreeMetadata(entry)), message: stored.message } }
  })
  return { key: keys[count - 1], rows }
}

export async function* iterateIndexedDBRows(
  db: IDBDatabase,
  request: SessionRowIterationRequest
): AsyncGenerator<SessionStoredRow> {
  const { sessionId, threadId, signal } = request
  const exporting = request.consistency === 'export'
  if (exporting && request.expectedRevision !== undefined)
    throw new Error('Export row iteration cannot require a revision')
  if (!sessionId || threadId === '') throw new Error('Row iteration requires a valid identity')
  throwIfAborted(signal)
  let expected: number | null = null
  if (!exporting) {
    const initial = await transaction(db, 'readonly', async (tx) => {
      const current = await head(tx, sessionId)
      if (
        current?.sessionRecord &&
        threadId !== undefined &&
        !(await requestValue(tx.objectStore(THREADS).get([sessionId, threadId])))
      )
        throw new Error('Row iteration thread is missing')
      return current
    })
    expected = initial?.commitRevision ?? null
    if (request.expectedRevision !== undefined) assertRevision(sessionId, request.expectedRevision, expected)
    if (!initial?.sessionRecord) return
  }

  for (const kind of ['thread', 'message'] as const) {
    let after: IDBValidKey | undefined
    while (true) {
      throwIfAborted(signal)
      const result = await transaction(db, 'readonly', async (tx) => {
        if (!exporting) assertRevision(sessionId, expected, (await head(tx, sessionId))?.commitRevision ?? null)
        const isMessage = kind === 'message'
        const source = tx.objectStore(isMessage ? MESSAGE_TREE : THREADS)
        const prefix = isMessage && threadId !== undefined ? [sessionId, threadId] : [sessionId]
        const range = IDBKeyRange.bound(after ?? prefix, [...prefix, []], after !== undefined)
        if (isMessage) return readMessageBatch(tx, sessionId, source, range)
        const request = source.openCursor(range)
        const rows: SessionStoredRow[] = []
        let key: IDBValidKey | undefined
        for (let cursor = await requestValue(request); cursor; cursor = await requestValue(request)) {
          key = cursor.key
          const row = cursor.value as ThreadRow | RevisionHeadRow
          if (!isRevisionHeadRow(row) && (threadId === undefined || row.threadId === threadId))
            rows.push({ kind: 'thread', thread: row })
          if (rows.length >= ITERATION_BATCH_ROWS) break
          cursor.continue()
        }
        return key === undefined ? null : { key, rows }
      })
      if (!result) break
      after = result.key
      throwIfAborted(signal)
      for (const row of result.rows) {
        throwIfAborted(signal)
        yield row
      }
    }
  }
  throwIfAborted(signal)
  if (!exporting)
    await transaction(db, 'readonly', async (tx) => {
      assertRevision(sessionId, expected, (await head(tx, sessionId))?.commitRevision ?? null)
    })
}

function visitStage(tx: IDBTransaction, id: string, visit: (row: StageRow) => void | Promise<void>): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = tx.objectStore(ROW_TRANSFER_STAGE).openCursor(sessionRange(id))
    request.onerror = () => reject(request.error)
    request.onsuccess = async () => {
      try {
        const cursor = request.result
        if (!cursor) return resolve()
        await visit(cursor.value as StageRow)
        cursor.continue()
      } catch (error) {
        reject(error)
      }
    }
  })
}

export async function stageIndexedDBRows(
  db: IDBDatabase,
  input: SessionRowCommit,
  expectedRevision: number | null
): Promise<SessionRowWriter> {
  const commit = structuredClone(input)
  const sessionId = commit.record.id
  if (
    !sessionId ||
    commit.record.rowFormatVersion !== 3 ||
    !commit.record.activeThreadId ||
    !Number.isSafeInteger(commit.revision) ||
    commit.revision !== (expectedRevision ?? 0) + 1
  )
    throw new Error('Row candidate commit is invalid')
  await transaction(db, 'readonly', async (tx) =>
    assertRevision(sessionId, expectedRevision, storedRevision(await head(tx, sessionId)))
  )
  const stageId = uuid()
  let phase: 'collecting' | 'published' | 'failed' | 'disposed' = 'collecting'
  let tail: Promise<void> = Promise.resolve()
  const enqueue = (work: () => Promise<void>) => {
    const result = tail.then(work)
    tail = result.catch(() => {})
    return result
  }
  const append = (inputRow: StageRow): Promise<void> => {
    let row: StageRow
    try {
      row = structuredClone(inputRow)
      if (row.kind === 'message') {
        row.value.facts = deriveMessageFacts(row.value.message)
        row.value.selected = false
      }
    } catch (error) {
      return enqueue(async () => {
        if (phase === 'collecting') phase = 'failed'
        throw error
      })
    }
    return enqueue(async () => {
      if (phase !== 'collecting') throw new Error('Row candidate is closed')
      try {
        if (row.value.sessionId !== sessionId || !row.value.threadId || row.value.threadId === REVISION_HEAD_THREAD_ID)
          throw new Error('Row candidate has an invalid identity')
        if (row.kind === 'message' && (!row.id || !row.value.message || row.value.message.id !== row.id))
          throw new Error('Row candidate message body is invalid')
        await transaction(
          db,
          'readwrite',
          async (tx) => {
            await requestValue(tx.objectStore(ROW_TRANSFER_STAGE).add(row))
          },
          [ROW_TRANSFER_STAGE]
        )
      } catch (error) {
        phase = 'failed'
        throw error
      }
    })
  }
  return {
    appendThread: (thread) => append({ stageId, kind: 'thread', id: thread.threadId, value: thread }),
    appendMessage: (message) => append({ stageId, kind: 'message', id: message.messageId, value: message }),
    publish: () =>
      enqueue(async () => {
        if (phase !== 'collecting') throw new Error('Row candidate is closed')
        try {
          await transaction(
            db,
            'readwrite',
            async (tx) => {
              assertRevision(sessionId, expectedRevision, storedRevision(await head(tx, sessionId)))
              let activeThreads = 0
              const stage = tx.objectStore(ROW_TRANSFER_STAGE)
              await visitStage(tx, stageId, async (entry) => {
                if (entry.kind !== 'thread') return
                const thread = entry.value
                if (thread.threadOrder === -1) {
                  activeThreads++
                  if (thread.threadId !== commit.record.activeThreadId)
                    throw new Error('Active copied thread is missing')
                }
                let next = thread.rootMessageId
                let parent: string | null = null
                let depth = 0
                while (next !== null) {
                  const message = await requestValue<StageMessage | undefined>(stage.get([stageId, 'message', next]))
                  if (
                    !message ||
                    message.value.threadId !== thread.threadId ||
                    message.value.parentMessageId !== parent ||
                    message.value.selected
                  )
                    throw new Error('Invalid selected row path')
                  message.value.selected = true
                  message.pathDepth = depth++
                  await requestValue(stage.put(message))
                  parent = next
                  next = message.value.activeChildId
                }
                if (parent !== thread.activeLeafMessageId) throw new Error('Invalid selected row leaf')
              })
              if (activeThreads !== 1) throw new Error('Active copied thread is missing')
              for (const store of [THREADS, MESSAGES, MESSAGE_TREE, SESSION_ROW_TOKEN_CACHE_STORE])
                await requestValue(tx.objectStore(store).delete(sessionRange(sessionId)))
              await visitStage(tx, stageId, (entry) => {
                if (entry.kind === 'thread') {
                  tx.objectStore(THREADS).put(entry.value)
                } else {
                  const row = entry.value
                  tx.objectStore(MESSAGES).put({ ...messageMetadata(row), message: row.message })
                  putTranscriptMessage(tx, row)
                }
              })
              await requestValue(tx.objectStore(THREADS).put(revisionHead(sessionId, commit)))
              invalidateIndexedDBResources(tx, sessionId)
              await requestValue(tx.objectStore(ROW_TRANSFER_STAGE).delete(sessionRange(stageId)))
            },
            [...ROW_STORES, ROW_TRANSFER_STAGE]
          )
          phase = 'published'
        } catch (error) {
          phase = 'failed'
          throw error
        }
      }),
    dispose: () =>
      enqueue(async () => {
        if (phase === 'disposed') return
        await transaction(
          db,
          'readwrite',
          async (tx) => {
            await requestValue(tx.objectStore(ROW_TRANSFER_STAGE).delete(sessionRange(stageId)))
          },
          [ROW_TRANSFER_STAGE]
        )
        phase = 'disposed'
      }),
  }
}
