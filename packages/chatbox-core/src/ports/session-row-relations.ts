import type { ContextWindowRequest } from '../session/context-window'
import type {
  MessageRowKind,
  MessageRowMetadata,
  MessageRowStatus,
  SessionMessageFacts,
  SessionThreadSummary,
  ThreadRow,
} from '../session/session-tree/types'
import type { CompactionPoint } from '../types/session'
import type { SessionContextBeforeTarget } from './session-context-source'
import type { SessionRowCommit, SessionThreadPageCursor, SessionThreadPageRequest } from './session-row-store'
import type { SessionTranscriptThread } from './session-transcript-source'

export type SessionKnownMessageMetadata = MessageRowMetadata & { facts: SessionMessageFacts; selected: boolean }
export interface SessionProjectionUnavailable extends SessionRowCommit {
  status: 'projection-unavailable'
  messageIds: string[]
  threadIds: string[]
}

export interface SessionMessageMetadataRequest {
  sessionId: string
  messageIds: string[]
  expectedRevision: number
}
export type SessionMessageMetadataRead =
  | (SessionRowCommit & { status: 'ready'; rows: SessionKnownMessageMetadata[]; missingMessageIds: string[] })
  | SessionProjectionUnavailable

export type SessionMessageRelationsSelector =
  | {
      kind: 'children'
      parentMessageId: string | null
      reverse?: boolean
      boundary?: { siblingOrder: number; messageId: string }
      branchId?: string
    }
  | { kind: 'ancestors'; messageId: string }
  | { kind: 'branch-origin'; messageId: string }
  | { kind: 'selected-path'; messageId: string; includeStart?: boolean }
  | { kind: 'subtree'; rootMessageId: string }
  | { kind: 'selected-facts'; paused: true }
  | { kind: 'status'; status: 'generating' }

/** Opaque continuation fixed to one selector, page size, thread, and commit. */
export interface SessionMessageRelationsCursor {
  sessionId: string
  threadId: string
  revision: number
  selectorKey: string
  limit: number
  position: string
}
export interface SessionMessageRelationsRequest {
  sessionId: string
  threadId: string
  selector: SessionMessageRelationsSelector
  limit: number
  cursor?: SessionMessageRelationsCursor
  expectedRevision: number
}
export type SessionMessageRelationsPage =
  | (SessionRowCommit & {
      status: 'ready'
      rows: SessionKnownMessageMetadata[]
      nextCursor: SessionMessageRelationsCursor | null
    })
  | (SessionRowCommit & { status: 'target-missing'; messageId: string })
  | SessionProjectionUnavailable

export interface SessionThreadStateRequest {
  sessionId: string
  threadId?: string
  expectedRevision: number
}
export type SessionThreadStateRead =
  | (SessionRowCommit & { status: 'ready'; thread: ThreadRow & { summary: SessionThreadSummary } })
  | SessionProjectionUnavailable

export interface SessionThreadSummariesRead extends SessionRowCommit {
  threads: SessionTranscriptThread[]
  nextCursor: SessionThreadPageCursor | null
}

export interface SessionContextPathRequest {
  sessionId: string
  threadId: string
  /** The path's leaf; the path runs from the thread root to this message. */
  messageId: string
  /** Leave the leaf out of `beforeTarget`, as for a generation target. */
  excludeLeaf: boolean
  expectedRevision: number
}

/** The row facts context selection reads, copied out of the store's graph. */
export interface SessionContextPathEntry {
  messageId: string
  kind: MessageRowKind
  status: MessageRowStatus
  facts: Pick<
    SessionMessageFacts,
    | 'role'
    | 'contextEligible'
    | 'isForkMarker'
    | 'steered'
    | 'finishReason'
    | 'hasError'
    | 'retainsContentAfterError'
    | 'errorContentVersion'
    | 'hasToolCall'
    | 'promptCacheChars'
  >
}

export type SessionContextPathRead =
  | (SessionRowCommit & {
      status: 'ready'
      /** Root first, leaf last. */
      entries: SessionContextPathEntry[]
      beforeTarget: SessionContextBeforeTarget
    })
  /** The store cannot vouch for the path; callers read it through relation pages instead. */
  | (SessionRowCommit & { status: 'unavailable' })

export interface SessionContextWindowRequest extends ContextWindowRequest {
  sessionId: string
  threadId: string
  expectedRevision: number
  /** The thread row read at `expectedRevision`; the store's selected path must match it. */
  rootMessageId: string | null
  activeLeafMessageId: string | null
}

/** A bounded context read: the selected window of a selected path, without its other rows. */
export interface SessionContextWindow {
  /** Selected entries in selection order; the reserved current input is left out. */
  selected: SessionContextPathEntry[]
  /** Candidate entries in path order, with the applied point's boundary while its summary is kept. */
  candidates: SessionContextPathEntry[]
  compactionPoint?: CompactionPoint
  canManualCompact: boolean
  /** Light path facts; seeds and resource keys only when `pathResources` was requested. */
  beforeTarget: SessionContextBeforeTarget
  /** Length and fingerprint of the whole selected path, which freeze a generation's conversation scope. */
  scope: { length: number; fingerprint: string }
  /** Path rows the store visited for this read. */
  rowsRead: number
}

export type SessionContextWindowRead =
  | (SessionRowCommit & { status: 'ready'; window: SessionContextWindow })
  /** The bounded read does not apply (or the store cannot vouch for it); callers read the whole path. */
  | (SessionRowCommit & { status: 'unavailable'; reason: string })

export interface SessionRowRelationsPort {
  readMessageMetadata(request: SessionMessageMetadataRequest): Promise<SessionMessageMetadataRead | null>
  readMessageRelationsPage(request: SessionMessageRelationsRequest): Promise<SessionMessageRelationsPage | null>
  /**
   * One read of a whole causal path for context planning, without materializing its rows.
   * Stores that keep the thread graph in memory implement it; others leave it out.
   */
  readContextPath?(request: SessionContextPathRequest): Promise<SessionContextPathRead | null>
  /**
   * The context window of a target on the thread's selected path, read from a selected-path
   * index of the store's resident graph instead of the whole path. Optional; stores without
   * it, and every `unavailable` answer, make callers take the whole-path read.
   */
  readContextWindow?(request: SessionContextWindowRequest): Promise<SessionContextWindowRead | null>
  readThreadState(request: SessionThreadStateRequest): Promise<SessionThreadStateRead | null>
  readThreadSummariesPage(request: SessionThreadPageRequest): Promise<SessionThreadSummariesRead | null>
}

/** Range operations use the old committed relationships and run before explicit upserts. */
export interface SessionRowRangeMutations {
  siblingShifts?: Array<{ threadId: string; parentMessageId: string | null; afterSiblingOrder: number; delta: number }>
  /** Collapse a deleted pivot into its existing parent, preserving its children's order and subtrees. */
  insertParents?: Array<{ threadId: string; parentMessageId: string; newParentMessageId: string }>
  reparentChildren?: Array<{
    threadId: string
    parentMessageId: string
    newParentMessageId: string
    siblingOrderOffset: number
    branchId?: string | null
  }>
  /** Replace a deleted pivot with a new row at the same parent, sibling position, and branch identity. */
  replaceMessagePivots?: Array<{ threadId: string; messageId: string; replacementMessageId: string }>
  expandForks?: Array<{ threadId: string; branchPointId: string }>
  deleteArchivedThreads?: boolean
  deleteSubtrees?: Array<{ threadId: string; rootMessageId: string }>
  deleteThreadMessages?: string[]
  /** Explicit clear-all operation; retained rows are supplied by the same transaction's upserts. */
  deleteSessionMessages?: boolean
}
