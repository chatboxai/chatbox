import type { SessionRowCommit } from '../ports/session-row-store'
import type { MessageRow, MessageRowMetadata, ThreadRow } from '../session/session-tree/types'
import { rowExtra } from './session-row-projection-sql'

export type SessionRowSqlBindValue = string | number | null

export interface SessionRowSqlStatement {
  sql: string
  params: SessionRowSqlBindValue[]
  kind?:
    | 'delete-session-threads'
    | 'delete-session-messages'
    | 'guard-revision-exhaustion'
    | 'advance-session-revision'
    | 'upsert-thread'
    | 'upsert-message'
    | 'delete-stale-text-tokens'
    /** Clears the session resource library's verified marker in the publishing transaction. */
    | 'invalidate-resource-library'
}

export interface SessionRowSqlBatchOptions {
  sessionId: string
  mode: 'replace' | 'delete' | 'local-diff'
  expectedRevision?: number | null
  resultRevision?: number
}

export interface SessionRowSqlDatabase {
  /** Only JSON bridge transports need a per-statement envelope limit. */
  readonly maxStatementBytes?: number
  /** Runs DDL that may hold several statements. */
  execute(sql: string): Promise<void>
  query<T>(sql: string, params?: SessionRowSqlBindValue[]): Promise<T[]>
  /** Consumes statements once and publishes atomically; iteration or execution failure leaves current rows unchanged. */
  executeBatch(statements: Iterable<SessionRowSqlStatement>, options?: SessionRowSqlBatchOptions): Promise<void>
}

export interface SessionRowSqlReadOptions {
  /** JSON bridge budgets are optional for structured native transports. Row and bind limits still apply. */
  readByteBudget?: 'bounded' | 'none'
}

const THREAD_COLUMNS =
  'session_id, thread_id, threadOrder, name, created_at, root_message_id, active_leaf_message_id, compaction_points_json, session_prompt_context_snapshot_json, session_record_json, commit_revision, projection_json'
export const MESSAGE_COLUMNS =
  'session_id, message_id, thread_id, parent_message_id, active_child_id, siblingOrder, kind, status, created_at, updated_at, branch_id, payload_id, payload_utf8_length, row_metadata_json'
const UPSERT_THREAD_SQL = `INSERT OR REPLACE INTO session_threads (${THREAD_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
const UPSERT_MESSAGE_SQL = `INSERT OR REPLACE INTO session_messages (${MESSAGE_COLUMNS}, message_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
const STRUCTURAL_ID_BYTES = 1024
const textEncoder = new TextEncoder()
let payloadSequence = 0

function serializeJson(value: unknown, description: string): string {
  const serialized = JSON.stringify(value)
  if (serialized === undefined) {
    throw new Error(`${description} is not JSON serializable`)
  }
  return serialized
}

export function requireSessionId(sessionId: string, description: string): void {
  if (!sessionId) {
    throw new Error(`${description} is missing a sessionId`)
  }
  if (textEncoder.encode(sessionId).byteLength > STRUCTURAL_ID_BYTES) {
    throw new Error(`${description} has an oversized sessionId`)
  }
}

function requireStructuralId(value: string | null, description: string): void {
  if (value !== null && textEncoder.encode(value).byteLength > STRUCTURAL_ID_BYTES) {
    throw new Error(`${description} is oversized`)
  }
}

export function validateThreadRow(thread: ThreadRow, sessionId: string): void {
  requireSessionId(thread.sessionId, 'thread row')
  if (!thread.threadId) {
    throw new Error('thread row is missing a threadId')
  }
  requireStructuralId(thread.threadId, 'threadId')
  requireStructuralId(thread.rootMessageId, `thread ${thread.threadId} rootMessageId`)
  requireStructuralId(thread.activeLeafMessageId, `thread ${thread.threadId} activeLeafMessageId`)
  if (thread.sessionId !== sessionId) {
    throw new Error(`thread ${thread.threadId} belongs to session ${thread.sessionId}`)
  }
  if (thread.threadOrder !== -1 && thread.name === null) {
    throw new Error(`archived thread ${thread.threadId} is missing a name`)
  }
}

export function validateMessageRow(message: MessageRowMetadata, sessionId: string): void {
  requireSessionId(message.sessionId, 'message row')
  if (!message.threadId) {
    throw new Error('message row is missing a threadId')
  }
  if (!message.messageId) {
    throw new Error('message row is missing a messageId')
  }
  requireStructuralId(message.threadId, `message ${message.messageId} threadId`)
  requireStructuralId(message.messageId, 'messageId')
  requireStructuralId(message.parentMessageId, `message ${message.messageId} parentMessageId`)
  requireStructuralId(message.activeChildId, `message ${message.messageId} activeChildId`)
  requireStructuralId(message.pendingBranchId ?? null, `message ${message.messageId} pendingBranchId`)
  requireStructuralId(message.forkPivotId ?? null, `message ${message.messageId} forkPivotId`)
  if (message.fork) {
    requireStructuralId(message.fork.pivotId, 'fork pivotId')
    requireStructuralId(message.fork.branchPointId, 'fork branchPointId')
    requireStructuralId(message.fork.selectedBranchId, 'fork selectedBranchId')
  }
  requireStructuralId(message.branchId, `message ${message.messageId} branchId`)
  if (message.sessionId !== sessionId) {
    throw new Error(`message ${message.messageId} belongs to session ${message.sessionId}`)
  }
}

export function threadStatement(thread: ThreadRow, commit?: SessionRowCommit): SessionRowSqlStatement {
  const activeCommit = thread.threadOrder === -1 ? commit : undefined
  return {
    kind: 'upsert-thread',
    sql: UPSERT_THREAD_SQL,
    params: [
      thread.sessionId,
      thread.threadId,
      thread.threadOrder,
      thread.name,
      thread.createdAt,
      thread.rootMessageId,
      thread.activeLeafMessageId,
      serializeJson(thread.compactionPoints, `thread ${thread.threadId} compaction points`),
      thread.sessionPromptContextSnapshot === undefined
        ? null
        : serializeJson(thread.sessionPromptContextSnapshot, `thread ${thread.threadId} prompt context snapshot`),
      activeCommit ? serializeJson(activeCommit.record, `thread ${thread.threadId} session record`) : null,
      activeCommit?.revision ?? null,
      thread.summary || thread.control ? JSON.stringify({ summary: thread.summary, control: thread.control }) : null,
    ],
  }
}

function createPayloadId(message: MessageRow): string {
  payloadSequence += 1
  const runtimeCrypto = (globalThis as typeof globalThis & { crypto?: { randomUUID?: () => string } }).crypto
  const nonce = runtimeCrypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${payloadSequence.toString(36)}`
  return `${message.sessionId}:${message.messageId}:${nonce}`
}

export function* messageStatements(message: MessageRow): Generator<SessionRowSqlStatement> {
  const payload = { ...message.message }
  const serialized = serializeJson(payload, `message ${message.messageId}`)
  const payloadId = createPayloadId(message)
  const utf8Length = textEncoder.encode(serialized).byteLength
  yield {
    kind: 'upsert-message',
    sql: UPSERT_MESSAGE_SQL,
    params: [
      message.sessionId,
      message.messageId,
      message.threadId,
      message.parentMessageId,
      message.activeChildId,
      message.siblingOrder,
      message.kind,
      message.status,
      message.createdAt,
      message.updatedAt,
      message.branchId,
      payloadId,
      utf8Length,
      rowExtra(message),
      serialized,
    ],
  }
}
