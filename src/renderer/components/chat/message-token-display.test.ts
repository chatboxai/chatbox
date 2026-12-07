import type { Message } from '@shared/types'
import { describe, expect, it } from 'vitest'
import { getMessageTokensPerSecond } from './message-token-display'

function assistantMessage(patch: Partial<Message> = {}): Message {
  return {
    id: 'assistant-1',
    role: 'assistant',
    contentParts: [{ type: 'text', text: 'hello' }],
    finishReason: 'stop',
    ...patch,
  } as Message
}

describe('getMessageTokensPerSecond', () => {
  it('uses decode time, not prefill, to compute the average speed', () => {
    const message = assistantMessage({
      usage: { outputTokens: 100 },
      firstTokenLatency: 500,
      generationDuration: 2500,
    })

    // 100 tokens over 2000ms of decoding = 50 tok/s.
    expect(getMessageTokensPerSecond(message)).toBeCloseTo(50)
  })

  it('falls back to the whole generation duration when no first-token latency was recorded', () => {
    const message = assistantMessage({
      usage: { outputTokens: 40 },
      generationDuration: 1000,
    })

    expect(getMessageTokensPerSecond(message)).toBeCloseTo(40)
  })

  it('falls back to the persisted output token count and wall-clock timestamps', () => {
    expect(
      getMessageTokensPerSecond(assistantMessage({ tokenCount: 30, firstTokenLatency: 1000, generationDuration: 2000 }))
    ).toBeCloseTo(30)

    // Messages stored before generationDuration was captured can still use the
    // creation/update timestamps as a rough wall-clock duration.
    expect(
      getMessageTokensPerSecond(assistantMessage({ tokenCount: 20, timestamp: 1000, updatedAt: 3000 }))
    ).toBeCloseTo(10)
  })

  it('returns undefined instead of a made-up number', () => {
    expect(getMessageTokensPerSecond(assistantMessage({ generationDuration: 1000 }))).toBeUndefined()
    expect(getMessageTokensPerSecond(assistantMessage({ usage: { outputTokens: 10 } }))).toBeUndefined()
    expect(
      getMessageTokensPerSecond(assistantMessage({ usage: { outputTokens: 0 }, generationDuration: 1000 }))
    ).toBeUndefined()
  })

  it('falls back to the total duration when the first token arrives with the only chunk', () => {
    const message = assistantMessage({
      usage: { outputTokens: 20 },
      firstTokenLatency: 1000,
      generationDuration: 1000,
    })

    expect(getMessageTokensPerSecond(message)).toBeCloseTo(20)
  })

  it('ignores unfinished or failed replies', () => {
    expect(
      getMessageTokensPerSecond(
        assistantMessage({ generating: true, usage: { outputTokens: 10 }, generationDuration: 1000 })
      )
    ).toBeUndefined()
    expect(
      getMessageTokensPerSecond(
        assistantMessage({ error: 'boom', usage: { outputTokens: 10 }, generationDuration: 1000 })
      )
    ).toBeUndefined()
  })
})
