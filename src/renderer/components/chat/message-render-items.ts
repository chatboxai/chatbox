import type { MessageRow } from '@chatbox/core/session/session-tree'
import type { SessionTranscriptThread } from '@chatbox/core/ports'

// MessageList renders the latest user turn and its assistant reply as ONE Virtuoso item
// (so they scroll as a unit while streaming). Every consumer that needs a Virtuoso item
// index for a message (e.g. scrollToMessage) must locate it through the items built
// here, or scrolling to anything at/after the latest user message lands wrong.

export type MessageRenderRow = Pick<MessageRow, 'messageId' | 'threadId' | 'message' | 'fork'>

export type MessageRenderItem =
  | { type: 'thread'; key: string; rows: []; thread: SessionTranscriptThread }
  | {
      type: 'message'
      key: string
      rows: [MessageRenderRow]
    }
  | {
      type: 'group'
      key: string
      rows: [MessageRenderRow] | [MessageRenderRow, MessageRenderRow]
    }

/**
 * Index of the latest user message when it starts a grouped last turn, -1 otherwise.
 * Grouping applies when the latest user message is the last message, or is directly
 * followed by an assistant reply that is not a fork marker.
 */
function findGroupedLastTurnStart(rows: readonly MessageRenderRow[]): number {
  let latestUserIndex = -1
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].message.role === 'user') {
      latestUserIndex = i
      break
    }
  }
  if (latestUserIndex < 0) return -1

  const reply = rows[latestUserIndex + 1]?.message
  const shouldGroupLastTurn =
    latestUserIndex === rows.length - 1 || (reply?.role === 'assistant' && !reply.isForkMarker)

  return shouldGroupLastTurn ? latestUserIndex : -1
}

export function buildMessageRenderItems(
  rows: readonly MessageRenderRow[],
  lastUserMessageId?: string | null
): MessageRenderItem[] {
  const candidate = findGroupedLastTurnStart(rows)
  const groupStart =
    lastUserMessageId === undefined || rows[candidate]?.messageId === lastUserMessageId ? candidate : -1
  const items: MessageRenderItem[] = []

  for (let i = 0; i < rows.length; i++) {
    if (i === groupStart) {
      const reply = rows[i + 1]
      const groupedRows: [MessageRenderRow] | [MessageRenderRow, MessageRenderRow] =
        reply?.message.role === 'assistant' ? [rows[i], reply] : [rows[i]]

      items.push({
        type: 'group',
        // Key the last-turn group by the user message only. Including the
        // assistant id would change the Virtuoso item identity when the reply
        // arrives (group-u1 → group-u1-a1) and remount the user bubble.
        key: `group-${groupedRows[0].messageId}`,
        rows: groupedRows,
      })
      if (groupedRows.length === 2) {
        i++
      }
      continue
    }

    items.push({
      type: 'message',
      key: rows[i].messageId,
      rows: [rows[i]],
    })
  }

  return items
}

export function buildTranscriptRenderItems(
  rows: readonly MessageRow[],
  threads: readonly SessionTranscriptThread[]
): MessageRenderItem[] {
  const result: MessageRenderItem[] = []
  const ordered = [...threads].sort(
    (a, b) => (a.threadOrder < 0 ? Infinity : a.threadOrder) - (b.threadOrder < 0 ? Infinity : b.threadOrder)
  )
  for (const thread of ordered) {
    const threadRows = rows.filter((row) => row.threadId === thread.threadId)
    if (!threadRows.length && thread.rootMessageId === null) {
      result.push({ type: 'thread', key: `thread-${thread.threadId}`, rows: [], thread })
    } else result.push(...buildMessageRenderItems(threadRows, thread.summary?.lastUserMessageId ?? null))
  }
  return result
}
