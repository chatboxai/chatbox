import { describe, expect, test } from 'vitest'
import type { Message } from '../../types'
import { halvedSummaryLimit, MIN_SEGMENT_TOKENS, selectSummarySegment } from './compaction-segment'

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

test('halves only rejected history, keeping the previous summary intact', () => {
  const summary = sized('s1', 'assistant', 900, { isSummary: true })
  expect(halvedSummaryLimit([summary, sized('u1', 'user', 2000)])).toBe(1900)
  expect(halvedSummaryLimit([summary, sized('u1', 'user', 1000)])).toBeUndefined()
})
