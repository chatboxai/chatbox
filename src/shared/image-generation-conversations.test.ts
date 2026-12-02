import { describe, expect, it } from 'vitest'
import { getImageConversationHistoryRecord, groupImageGenerationConversations } from './image-generation-conversations'
import type { ImageGeneration } from './types/image-generation'

function record(id: string, time: number, patch: Partial<ImageGeneration> = {}): ImageGeneration {
  return {
    id,
    createdAt: time,
    prompt: `Prompt ${id}`,
    model: { provider: 'openai', modelId: 'gpt-image-1' },
    referenceImages: [],
    generatedImages: [`image-${id}`],
    status: 'done',
    ...patch,
  }
}

describe('Image Creator conversations', () => {
  it('keeps iterations chronological and lists one row per chat ordered by its latest activity', () => {
    const original = record('original', 1, { conversationId: 'chat-a' })
    const other = record('other', 2, { conversationId: 'chat-b' })
    const edit = record('edit', 3, { conversationId: 'chat-a' })
    const chats = groupImageGenerationConversations([edit, other, original])
    expect(chats.map((chat) => chat.id)).toEqual(['chat-a', 'chat-b'])
    expect(chats[0].records.map((item) => item.id)).toEqual(['original', 'edit'])
    expect(getImageConversationHistoryRecord(chats[0])).toMatchObject({
      id: 'edit',
      prompt: 'Prompt original',
      generatedImages: ['image-edit'],
    })
  })

  it('uses the last image and matching thumbnail from the newest AI response', () => {
    const chats = groupImageGenerationConversations([
      record('original', 1, { conversationId: 'chat' }),
      record('edit', 2, {
        conversationId: 'chat',
        generatedImages: ['edit-a', 'edit-b'],
        generatedImageThumbnails: ['thumb-a', 'thumb-b'],
      }),
    ])
    expect(getImageConversationHistoryRecord(chats[0])).toMatchObject({
      generatedImages: ['edit-b'],
      generatedImageThumbnails: ['thumb-b'],
    })
  })

  it.each(['pending', 'generating', 'error'] as const)('retains the last AI preview during a %s edit', (status) => {
    const chats = groupImageGenerationConversations([
      record('first', 1, { conversationId: 'chat' }),
      record('latest', 2, { conversationId: 'chat', status, generatedImages: [] }),
    ])
    expect(getImageConversationHistoryRecord(chats[0])).toMatchObject({
      id: 'latest',
      status,
      generatedImages: ['image-first'],
    })
    expect(chats[0].records).toHaveLength(2)
  })

  it('recovers old edit chains from parent links even when pages are out of order', () => {
    const chats = groupImageGenerationConversations([
      record('third', 3, { parentIds: ['second'] }),
      record('first', 1),
      record('second', 2, { parentIds: ['first'] }),
    ])
    expect(chats).toHaveLength(1)
    expect(chats[0].id).toBe('first')
    expect(chats[0].records.map((item) => item.id)).toEqual(['first', 'second', 'third'])
  })

  it('keeps a New Creation separate even when an older chat image is attached', () => {
    const chats = groupImageGenerationConversations([
      record('first', 1, { conversationId: 'old' }),
      record('second', 2, { conversationId: 'new', parentIds: ['first'], referenceImages: ['image-first'] }),
    ])
    expect(chats.map((chat) => chat.id)).toEqual(['new', 'old'])
  })

  it('continues a legacy chat using its recovered identity without changing the original records', () => {
    const first = record('first', 1)
    const chats = groupImageGenerationConversations([first, record('edit', 2, { conversationId: 'first' })])
    expect(chats).toHaveLength(1)
    expect(first).not.toHaveProperty('conversationId')
  })

  it('keeps unlinked old records separate and tolerates missing parents and cycles', () => {
    expect(
      groupImageGenerationConversations([record('a', 1), record('b', 2, { parentIds: ['missing'] })])
    ).toHaveLength(2)
    expect(
      groupImageGenerationConversations([record('a', 1, { parentIds: ['b'] }), record('b', 2, { parentIds: ['a'] })])
    ).toHaveLength(1)
  })
})
