import { describe, expect, test } from 'vitest'
import type { Message } from '../../types'
import { MIN_SEGMENT_TOKENS, SummaryInputLimit, selectSummarySegment } from './compaction-segment'

/** Plain `x` text estimates at a quarter token per character. */
function sized(id: string, role: Message['role'], tokens: number, extra: Partial<Message> = {}): Message {
  return { id, role, contentParts: [{ type: 'text', text: 'x'.repeat(tokens * 4) }], ...extra }
}

const textOf = (message: Message) =>
  message.contentParts.map((part) => (part.type === 'text' ? part.text : '')).join('')

describe('selectSummarySegment', () => {
  test('takes every message when the whole history fits', () => {
    const messages = [sized('u1', 'user', 100), sized('a1', 'assistant', 100)]
    expect(selectSummarySegment(messages, 1000)).toMatchObject({ boundaryIndex: 1, messages, tokens: 200 })
  })

  test('ends the longest fitting prefix on a message a summary can follow', () => {
    const messages = [
      sized('system', 'system', 50),
      sized('s1', 'assistant', 50, { isSummary: true }),
      sized('u1', 'user', 300),
      sized('a1', 'assistant', 300),
      sized('marker', 'assistant', 10, { isForkMarker: true }),
      sized('u2', 'user', 300),
    ]
    const segment = selectSummarySegment(messages, 750)
    expect(segment?.messages.map((message) => message.id)).toEqual(['system', 's1', 'u1', 'a1'])
    expect(segment?.boundaryIndex).toBe(3)
  })

  test('keeps the head and tail of a first message that alone exceeds the limit', () => {
    const text = `HEAD${'x'.repeat(20_000)}TAIL`
    const messages = [
      sized('s1', 'assistant', 100, { isSummary: true }),
      { id: 'u1', role: 'user', contentParts: [{ type: 'text', text }] } satisfies Message,
      sized('a1', 'assistant', 100),
    ]
    const segment = selectSummarySegment(messages, 2000)!
    expect(segment.boundaryIndex).toBe(1)
    expect(segment.tokens).toBeLessThanOrEqual(2000)
    const shortened = textOf(segment.messages[1])
    expect(shortened.startsWith('HEAD')).toBe(true)
    expect(shortened.endsWith('TAIL')).toBe(true)
    expect(shortened).toMatch(/\[… \d+ characters omitted …\]/)
    // The caller's message is not modified.
    expect(textOf(messages[1])).toBe(text)
  })

  test('has no segment when no message can close one or the leading messages leave no room', () => {
    expect(selectSummarySegment([sized('system', 'system', 100)], 1000)).toBeUndefined()
    const crowded = [sized('s1', 'assistant', 900, { isSummary: true }), sized('u1', 'user', 5000)]
    expect(selectSummarySegment(crowded, 900 + MIN_SEGMENT_TOKENS - 1)).toBeUndefined()
  })
})

describe('SummaryInputLimit', () => {
  test('uses the window estimate until the provider rejects a segment', () => {
    const limit = new SummaryInputLimit(30_000)
    limit.accept(20_000)
    expect(limit.tokens).toBe(30_000)
  })

  test('bisects between the largest accepted and the smallest rejected segment', () => {
    const limit = new SummaryInputLimit(30_000)
    expect(limit.reject(30_000)).toBe(true)
    expect(limit.tokens).toBe(15_000)
    limit.accept(14_000)
    expect(limit.tokens).toBe(22_000)
    expect(limit.reject(22_000)).toBe(true)
    expect(limit.tokens).toBe(18_000)
  })

  test('narrows an unknown window to the rejected size and grows back toward it', () => {
    const limit = new SummaryInputLimit(Number.POSITIVE_INFINITY)
    limit.reject(100_000)
    expect(limit.tokens).toBe(50_000)
    limit.accept(50_000)
    expect(limit.tokens).toBe(75_000)
  })

  test('restarts from half of a rejection at or below an accepted size', () => {
    const limit = new SummaryInputLimit(30_000)
    limit.reject(30_000)
    limit.accept(14_000)
    limit.reject(10_000)
    expect(limit.tokens).toBe(5_000)
  })

  test('stops once the limit falls below a useful segment', () => {
    const limit = new SummaryInputLimit(30_000)
    expect(limit.reject(2 * MIN_SEGMENT_TOKENS - 2)).toBe(false)
  })
})
