import { throwIfAborted } from '@chatbox/core/utils/abort'
import type { MessageContentToolCallPart } from '@shared/types'
import { currentBlobStorage } from '@/adapters/CurrentBlobStorage'
import platform from '@/platform'

type ToolOutput = { text: string; status: 'stored' | 'preview' | 'missing' }

function commandOutputPath(value: unknown): string | undefined {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return undefined
    }
  }
  if (value && typeof value === 'object' && 'outputFile' in value && typeof value.outputFile === 'string') {
    return value.outputFile
  }
}

export async function readConversationToolOutput(
  part: MessageContentToolCallPart,
  signal?: AbortSignal
): Promise<ToolOutput> {
  throwIfAborted(signal)
  const key = part.resultStorageKey
  const stored =
    key?.startsWith('tool-result:') && key.endsWith(`:${part.toolCallId}`)
      ? await currentBlobStorage.get(key).catch(() => null)
      : null
  throwIfAborted(signal)
  const result = stored ?? part.result
  const outputPath = commandOutputPath(result)
  const captured = outputPath
    ? await platform.readCommandOutputCapture?.(outputPath, part.toolCallId).catch(() => null)
    : null
  throwIfAborted(signal)
  if (captured != null) return { text: captured, status: 'stored' }
  if (result === undefined) return { text: '', status: 'missing' }
  const text = typeof result === 'string' ? result : (JSON.stringify(result, null, 2) ?? '')
  return { text, status: (part.resultStorageKey && stored === null) || outputPath ? 'preview' : 'stored' }
}

export const conversationToolRecords = {
  async readOutput(part: MessageContentToolCallPart, signal?: AbortSignal): Promise<string | null> {
    if (!part.resultStorageKey && !commandOutputPath(part.result)) return null
    const output = await readConversationToolOutput(part, signal)
    return output.status === 'missing' ? null : output.text
  },
}
