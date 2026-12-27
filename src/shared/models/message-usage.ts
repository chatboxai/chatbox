import type { LanguageModelUsage } from 'ai'
import type { MessageUsage } from '../types/session'

/** Projects provider token usage onto the fields persisted with a message. */
export function toMessageUsage(usage: LanguageModelUsage): MessageUsage {
  const fields: MessageUsage = {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens: usage.totalTokens,
    cachedInputTokens: usage.inputTokenDetails?.cacheReadTokens,
    reasoningTokens: usage.outputTokenDetails?.reasoningTokens,
  }
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
}

/** Sums two usage records field by field, keeping only fields reported by either side. */
export function addMessageUsage(left: MessageUsage | undefined, right: MessageUsage): MessageUsage {
  if (!left) return right
  const sum: MessageUsage = { ...left }
  for (const key of Object.keys(right) as (keyof MessageUsage)[]) {
    sum[key] = (left[key] ?? 0) + (right[key] ?? 0)
  }
  return sum
}
