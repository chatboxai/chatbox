import type { ImageGeneration } from './types/image-generation'

export interface ImageGenerationConversation {
  id: string
  records: ImageGeneration[]
  latest: ImageGeneration
  /** The last completed image remains the preview during a pending or failed edit. */
  preview?: ImageGeneration
}

export function groupImageGenerationConversations(records: ImageGeneration[]): ImageGenerationConversation[] {
  const byId = new Map(records.map((record) => [record.id, record]))
  const identities = new Map<string, string>()

  function identity(record: ImageGeneration): string {
    const path: ImageGeneration[] = []
    const visited = new Set<string>()
    let current = record
    while (!current.conversationId && !identities.has(current.id) && !visited.has(current.id)) {
      path.push(current)
      visited.add(current.id)
      // Old image-edit requests recorded their previous iteration as the first parent.
      const parentId = current.parentIds?.[0]
      const parent = parentId ? byId.get(parentId) : undefined
      if (!parent) break
      current = parent
    }
    const id = current.conversationId ?? identities.get(current.id) ?? current.id
    for (const item of path) identities.set(item.id, id)
    return id
  }

  const groups = new Map<string, ImageGenerationConversation>()
  const ordered = [...byId.values()].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  for (const record of ordered) {
    const id = identity(record)
    const conversation = groups.get(id) ?? { id, records: [], latest: record }
    conversation.records.push(record)
    conversation.latest = record
    if (record.generatedImages.length) conversation.preview = record
    groups.set(id, conversation)
  }
  return [...groups.values()].sort((a, b) => b.latest.createdAt - a.latest.createdAt)
}

/** History rows keep the latest request identity but show only the newest AI image. */
export function getImageConversationHistoryRecord(conversation: ImageGenerationConversation): ImageGeneration {
  const preview = conversation.preview
  const index = preview ? preview.generatedImages.length - 1 : -1
  return {
    ...conversation.latest,
    prompt: conversation.records[0].prompt,
    generatedImages: preview ? [preview.generatedImages[index]] : [],
    generatedImageThumbnails: preview
      ? [preview.generatedImageThumbnails?.[index] ?? preview.generatedImages[index]]
      : [],
  }
}
