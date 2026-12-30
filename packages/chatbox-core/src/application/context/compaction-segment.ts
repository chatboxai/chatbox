import type { Message } from '../../types'
import { isCompactionBoundaryMessage } from './compaction-boundary'
import { estimateSummaryInputTokens } from './compaction-summary'

/** Below this a segment cannot carry meaningful history. */
export const MIN_SEGMENT_TOKENS = 512
/** Room kept for the omission marker a shortened message gains. */
const OMISSION_MARKER_TOKENS = 32

export function halvedSummaryLimit(messages: Message[]): number | undefined {
  const first = messages.findIndex(isCompactionBoundaryMessage)
  if (first < 0) return undefined
  let prefix = 0
  let history = 0
  for (const [index, message] of messages.entries()) {
    if (index < first) prefix += estimateSummaryInputTokens(message)
    else history += estimateSummaryInputTokens(message)
  }
  const half = Math.floor(history / 2)
  const nextHistory = first < messages.length - 1 ? Math.max(half, estimateSummaryInputTokens(messages[first])) : half
  return nextHistory >= MIN_SEGMENT_TOKENS ? prefix + nextHistory : undefined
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
  const boundaryIndex = messages.findIndex(isCompactionBoundaryMessage)
  if (boundaryIndex === -1) return undefined
  const before = sizes.slice(0, boundaryIndex).reduce((sum, size) => sum + size, 0)
  let tokens = 0
  let fitting: { boundaryIndex: number; tokens: number } | undefined
  for (let index = 0; index < messages.length; index += 1) {
    tokens += sizes[index]
    if (tokens > limit) break
    if (isCompactionBoundaryMessage(messages[index])) fitting = { boundaryIndex: index, tokens }
  }
  if (fitting) {
    return {
      ...fitting,
      messages: messages.slice(0, fitting.boundaryIndex + 1),
    }
  }

  const room = limit - before
  if (room < MIN_SEGMENT_TOKENS) return undefined
  const shortened = keepHeadAndTail(messages[boundaryIndex], (room - OMISSION_MARKER_TOKENS) / sizes[boundaryIndex])
  const shortenedTokens = before + estimateSummaryInputTokens(shortened)
  if (shortenedTokens > limit) return undefined
  return {
    boundaryIndex,
    messages: [...messages.slice(0, boundaryIndex), shortened],
    tokens: shortenedTokens,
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
