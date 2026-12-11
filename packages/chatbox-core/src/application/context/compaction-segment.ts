import { summarizeConversation } from '@shared/prompts'
import type { Message } from '../../types'
import type { CompactionBudget } from '../token-estimation/math'
import { isCompactionBoundaryMessage } from './compaction-boundary'
import { estimateSummaryInputTokens } from './compaction-summary'

/** Share of the window a segment fills, leaving room for estimate error and the summary framing. */
const SEGMENT_FILL_RATIO = 0.9
/** Below this a segment cannot carry meaningful history. */
export const MIN_SEGMENT_TOKENS = 512
/** Room kept for the omission marker a shortened message gains. */
const OMISSION_MARKER_TOKENS = 32

/** History tokens one summary request can carry by the window estimate; unlimited when the window is unknown. */
export function getSummaryInputLimit(budget: CompactionBudget | null, language: string, prompt?: string): number {
  if (!budget) return Number.POSITIVE_INFINITY
  const instruction = summarizeConversation([], language, prompt)[0]
  return Math.floor(
    (budget.contextWindow - budget.summaryAllowanceTokens) * SEGMENT_FILL_RATIO -
      estimateSummaryInputTokens(instruction)
  )
}

/**
 * The segment size limit. It starts from the window estimate; once the provider rejects a segment the
 * estimate let through, the limit bisects between the largest accepted and the smallest rejected segment.
 */
export class SummaryInputLimit {
  private accepted = 0
  private rejected = Number.POSITIVE_INFINITY

  constructor(private readonly estimated: number) {}

  get tokens(): number {
    if (this.rejected === Number.POSITIVE_INFINITY) return this.estimated
    return Math.floor((this.accepted + this.rejected) / 2)
  }

  accept(segmentTokens: number): void {
    this.accepted = Math.max(this.accepted, segmentTokens)
  }

  /** Whether a smaller segment is still worth trying. */
  reject(segmentTokens: number): boolean {
    this.rejected = Math.min(this.rejected, segmentTokens)
    // A rejection at or below an accepted size means that size proves nothing for other content.
    if (this.accepted >= this.rejected) this.accepted = 0
    return this.tokens >= MIN_SEGMENT_TOKENS
  }
}

export interface SummarySegment {
  /** Index in the given messages of the message the segment's summary is placed after. */
  boundaryIndex: number
  /** The summary input; a message that alone exceeds the limit is cut to its head and tail. */
  messages: Message[]
  tokens: number
}

/**
 * The longest front segment of `messages` that fits `limit` and ends on a message a summary can follow.
 * When even the first such message does not fit, that message is shortened instead.
 */
export function selectSummarySegment(messages: Message[], limit: number): SummarySegment | undefined {
  const sizes = messages.map(estimateSummaryInputTokens)
  let tokens = 0
  let fitting: SummarySegment | undefined
  for (let index = 0; index < messages.length; index += 1) {
    tokens += sizes[index]
    if (tokens > limit) break
    if (isCompactionBoundaryMessage(messages[index]))
      fitting = { boundaryIndex: index, messages: messages.slice(0, index + 1), tokens }
  }
  if (fitting) return fitting

  const boundaryIndex = messages.findIndex(isCompactionBoundaryMessage)
  if (boundaryIndex === -1) return undefined
  const before = sizes.slice(0, boundaryIndex).reduce((sum, size) => sum + size, 0)
  const room = limit - before
  if (room < MIN_SEGMENT_TOKENS) return undefined
  const shortened = keepHeadAndTail(messages[boundaryIndex], (room - OMISSION_MARKER_TOKENS) / sizes[boundaryIndex])
  return {
    boundaryIndex,
    messages: [...messages.slice(0, boundaryIndex), shortened],
    tokens: before + estimateSummaryInputTokens(shortened),
  }
}

function keepHeadAndTail(message: Message, keepRatio: number): Message {
  return {
    ...message,
    contentParts: message.contentParts.map((part) => {
      if (part.type !== 'text') return part
      const keep = Math.floor(part.text.length * keepRatio)
      if (keep >= part.text.length) return part
      const head = Math.ceil(keep / 2)
      const omitted = part.text.length - keep
      return {
        ...part,
        text: `${part.text.slice(0, head)}\n\n[… ${omitted} characters omitted …]\n\n${part.text.slice(part.text.length - (keep - head))}`,
      }
    }),
  }
}
