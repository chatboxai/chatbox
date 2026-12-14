import type { CompactedAttachments } from '@shared/context/attachments'
import { IncompleteGenerationError } from '@shared/models/errors'
import type { Message } from '../../types'

/** A tool boundary in the active generation, independent of the selected UI branch. */
export interface GenerationCompactionRequest {
  kind: 'generation'
  targetMessageId: string
  retainedToolCallId: string
}

/** Compacts the target's causal path through the target and places the summary right after it. */
export interface TargetedCompactionRequest {
  kind: 'targeted'
  targetMessageId: string
}

export type CompactionRequest =
  | { kind: 'automatic'; pendingMessage?: Message }
  | { kind: 'manual' }
  | GenerationCompactionRequest
  | TargetedCompactionRequest

/** `estimatedCount` is re-estimated per segment and equals `index` on the last one. */
export interface CompactionSegmentProgress {
  index: number
  estimatedCount: number
}

export interface CompactionRunOptions {
  prompt?: string
  /** Called after admission, when this run owns the session compaction lifecycle. */
  onStart?: () => void
  onStreamUpdate?: (text: string) => void
  /** Called before each summary request when the history is compacted in several segments. */
  onSegment?: (segment: CompactionSegmentProgress) => void
  abortSignal?: AbortSignal
}

export type CompactionCoverage =
  | { kind: 'conversation'; boundaryMessageId: string }
  | { kind: 'targeted'; boundaryMessageId: string }
  | (GenerationCompactionRequest & { boundaryMessageId: string })

export type CompactionFailureCode =
  | 'session_not_found'
  | 'summary_failed'
  | 'no_messages'
  | 'update_failed'
  /** Nothing fits one summary request, not even a shortened message. */
  | 'too_long'
  /**
   * The history must be compacted in segments, but a segment summary cannot be placed: another branch
   * below that point already has its own compaction point.
   */
  | 'branch_conflict'

export interface CompactionFailure {
  code: CompactionFailureCode
  message: string
  cause?: unknown
}

export type CompactionServiceResult =
  | {
      status: 'compacted'
      summaryMessageId: string
      summary: string
      /** Attachments of the covered messages, which the summary carries as references. */
      attachments?: CompactedAttachments
      coverage: CompactionCoverage
      revision: number
    }
  | { status: 'skipped'; reason: 'not_needed' | 'no_model' | 'busy' | 'stale_path' }
  | { status: 'cancelled' }
  | { status: 'failed'; failure: CompactionFailure }

export function compactionFailureError(failure: CompactionFailure): Error {
  return failure.cause instanceof Error ? failure.cause : new Error(failure.message)
}

/** The failure text shown to the user: a localized reason for the failures users can act on, else the failure message. */
export function describeCompactionFailure(failure: CompactionFailure, t: (key: string) => string): string {
  if (failure.code === 'too_long') return t('This conversation is too long to compress with the current model.')
  if (failure.code === 'branch_conflict') {
    return t(
      'This conversation is too long to compress in one go, and another branch of it was already compressed below the point where it would be split. Switch to a model with a larger context window and try again.'
    )
  }
  if (!(failure.cause instanceof IncompleteGenerationError)) return failure.message
  return failure.cause.finishReason === 'content-filter'
    ? t(
        'Summary generation was interrupted by the provider’s content safety filter. Try again or switch to another model.'
      )
    : t('Summary generation was interrupted by an error. Please try again.')
}
