import { describe, expect, it } from 'vitest'
import { addMessageUsage } from './message-usage'

describe('addMessageUsage', () => {
  it('returns the right side when nothing has been accumulated', () => {
    expect(addMessageUsage(undefined, { totalTokens: 12 })).toEqual({ totalTokens: 12 })
  })

  it('sums fields reported by either side', () => {
    expect(
      addMessageUsage(
        { inputTokens: 10, outputTokens: 2, totalTokens: 12, cachedInputTokens: 4 },
        { inputTokens: 15, outputTokens: 3, totalTokens: 18, reasoningTokens: 1 }
      )
    ).toEqual({ inputTokens: 25, outputTokens: 5, totalTokens: 30, cachedInputTokens: 4, reasoningTokens: 1 })
  })
})
