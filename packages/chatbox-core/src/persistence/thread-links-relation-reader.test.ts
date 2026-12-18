import { afterEach, describe, expect, it, vi } from 'vitest'
import { deriveMessageFacts } from '../session/message-facts'
import type { ThreadRow } from '../session/session-tree/types'
import { type ThreadLink, ThreadLinks } from '../session/thread-links'
import { threadLinksRelationReader } from './thread-links-relation-reader'

const SESSION_ID = 'session'
const THREAD_ID = 'thread'

function linearLinks(count: number): ThreadLinks {
  const links: ThreadLink[] = []
  for (let index = 0; index < count; index++) {
    const messageId = `m${index}`
    const facts = deriveMessageFacts({
      id: messageId,
      role: index % 2 === 0 ? 'user' : 'assistant',
      contentParts: [{ type: 'text', text: `message ${index}` }],
      files: index === 1 ? [{ id: 'file', name: 'notes.txt', fileType: 'text/plain', storageKey: 'file-key' }] : [],
      timestamp: index,
    })
    links.push({
      sessionId: SESSION_ID,
      threadId: THREAD_ID,
      messageId,
      parentMessageId: index === 0 ? null : `m${index - 1}`,
      activeChildId: index === count - 1 ? null : `m${index + 1}`,
      siblingOrder: 0,
      kind: 'message',
      status: 'settled',
      createdAt: index,
      updatedAt: index,
      branchId: null,
      ...(index === 1
        ? { fork: { pivotId: 'm1', branchPointId: 'm0', selectedBranchId: 'b', count: 2, position: 0 } }
        : {}),
      facts: { ...facts, imageStorageKeys: index === 1 ? ['image-key'] : [] },
    })
  }
  return ThreadLinks.from(THREAD_ID, links)
}

function readerFor(graph: ThreadLinks) {
  const thread = { sessionId: SESSION_ID, threadId: THREAD_ID, rootMessageId: 'm0' } as ThreadRow
  return threadLinksRelationReader({
    message: async (id) => graph.get(id) ?? null,
    thread: async () => thread,
    loadThreadLinks: async () => graph,
  })
}

describe('threadLinksRelationReader', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('returns rows that callers can mutate without changing the shared graph', async () => {
    const graph = linearLinks(3)
    const reader = readerFor(graph)

    const [first] = await reader.path(THREAD_ID, 'm1', 'ancestors', 1)
    expect(first).toMatchObject({ messageId: 'm1', selected: true, fork: { count: 2 } })
    const { fork, facts } = first
    if (!fork || !facts?.seedAttachments || !facts.fileResourceKeys) throw new Error('Fixture row is incomplete')
    first.selected = false
    fork.count = 99
    facts.role = 'system'
    facts.imageStorageKeys.push('mutated')
    facts.seedAttachments[0].name = 'mutated'
    facts.fileResourceKeys.push('mutated')

    const [again] = await reader.path(THREAD_ID, 'm1', 'ancestors', 1)
    expect(again).toEqual({ ...graph.get('m1'), selected: true })
    expect(again).toMatchObject({
      fork: { count: 2 },
      facts: { role: 'assistant', imageStorageKeys: ['image-key'], seedAttachments: [{ name: 'notes.txt' }] },
    })
    expect(graph.get('m1')?.facts.imageStorageKeys).toEqual(['image-key'])
  })

  it('walks a long ancestor path without a structured clone per row', async () => {
    const count = 2_000
    const graph = linearLinks(count)
    const reader = readerFor(graph)
    const clone = vi.spyOn(globalThis, 'structuredClone')

    const rows = await reader.path(THREAD_ID, `m${count - 1}`, 'ancestors', count)

    expect(rows).toHaveLength(count)
    expect(rows[0].messageId).toBe(`m${count - 1}`)
    expect(rows.at(-1)?.messageId).toBe('m0')
    expect(clone).not.toHaveBeenCalled()
  })
})
