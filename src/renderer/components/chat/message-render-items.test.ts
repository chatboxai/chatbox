import type { Message } from '@shared/types'
import { describe, expect, it } from 'vitest'
import { buildMessageRenderItems, type MessageRenderRow } from './message-render-items'

function makeRow(id: string, role: Message['role'], isForkMarker?: boolean): MessageRenderRow {
  return { messageId: id, threadId: 't', message: { id, role, contentParts: [], isForkMarker } }
}

describe('buildMessageRenderItems', () => {
  it('groups the latest user message with its assistant reply', () => {
    const rows = [makeRow('u1', 'user'), makeRow('a1', 'assistant'), makeRow('u2', 'user'), makeRow('a2', 'assistant')]
    const items = buildMessageRenderItems(rows)
    expect(items.map((item) => item.type)).toEqual(['message', 'message', 'group'])
    expect(items[2].rows.map((row) => row.messageId)).toEqual(['u2', 'a2'])
  })

  it('groups a trailing user message alone while awaiting the reply', () => {
    const items = buildMessageRenderItems([makeRow('a1', 'assistant'), makeRow('u1', 'user')])
    expect(items.map((item) => item.type)).toEqual(['message', 'group'])
    expect(items[1].rows.map((row) => row.messageId)).toEqual(['u1'])
  })

  it('does not group when the reply is a fork marker', () => {
    const items = buildMessageRenderItems([makeRow('u1', 'user'), makeRow('a1', 'assistant', true)])
    expect(items.map((item) => item.type)).toEqual(['message', 'message'])
  })

  it('keeps messages after the grouped turn as their own items', () => {
    const items = buildMessageRenderItems([
      makeRow('u1', 'user'),
      makeRow('a1', 'assistant'),
      makeRow('a2', 'assistant'),
    ])
    expect(items.map((item) => item.type)).toEqual(['group', 'message'])
    expect(items[1].rows[0]?.messageId).toBe('a2')
  })

  it('keeps the last-turn group key stable when the assistant reply arrives', () => {
    const waiting = buildMessageRenderItems([makeRow('u1', 'user')])
    const replied = buildMessageRenderItems([makeRow('u1', 'user'), makeRow('a1', 'assistant')])
    expect(waiting[0]?.key).toBe('group-u1')
    expect(replied[0]?.key).toBe(waiting[0]?.key)
  })
})

// scrollToMessage locates a message's Virtuoso item via findIndex over the built
// items — every message must be findable in exactly one item.
describe('locating a message in the built items', () => {
  it('finds every message exactly once across grouping shapes', () => {
    const cases = [
      [makeRow('u1', 'user'), makeRow('a1', 'assistant'), makeRow('u2', 'user'), makeRow('a2', 'assistant')],
      [makeRow('u1', 'user')],
      [makeRow('a1', 'assistant'), makeRow('u1', 'user')],
      [makeRow('u1', 'user'), makeRow('a1', 'assistant'), makeRow('a2', 'assistant')],
      [makeRow('u1', 'user'), makeRow('a1', 'assistant', true)],
    ]
    for (const rows of cases) {
      const items = buildMessageRenderItems(rows)
      for (const row of rows) {
        const matches = items.filter((item) => item.rows.some((itemRow) => itemRow.messageId === row.messageId))
        expect(matches).toHaveLength(1)
      }
    }
  })

  it('maps both messages of the grouped last turn to the same item', () => {
    const rows = [makeRow('u1', 'user'), makeRow('a1', 'assistant'), makeRow('u2', 'user'), makeRow('a2', 'assistant')]
    const items = buildMessageRenderItems(rows)
    const findItemIndex = (id: string) => items.findIndex((item) => item.rows.some((row) => row.messageId === id))
    expect(findItemIndex('u2')).toBe(2)
    expect(findItemIndex('a2')).toBe(2)
    expect(findItemIndex('u1')).toBe(0)
  })
})
