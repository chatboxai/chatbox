import { isContextEligibleMessage } from '@shared/context/message-eligibility'
import type { Message } from '../../types'

/**
 * Find the last non-summary message that survives context eligibility filters.
 * Keep this predicate aligned with shared context building. System messages are
 * never boundaries: they are re-prepended to context after compaction, so a
 * summary "covering" only a system prompt would add noise without removing
 * anything.
 */
export function findLastCompactionBoundaryMessage(messages: Message[]): Message | undefined {
  return messages.findLast(isCompactionBoundaryMessage)
}

export function isCompactionBoundaryMessage(message: Message): boolean {
  return isContextEligibleMessage(message) && !message.isSummary && message.role !== 'system'
}
