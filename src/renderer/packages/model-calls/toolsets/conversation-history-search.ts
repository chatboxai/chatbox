import { SessionSearchService } from '@chatbox/core/application/session'
import { throwIfAborted } from '@chatbox/core/utils/abort'
import { validatedToolSchema } from '@shared/validated-tool-schema'
import type { ToolSet } from 'ai'
import { rendererApplication } from '@/app/renderer-application'
import { conversationToolRecords, readConversationToolOutput } from './conversation-tool-output'

const MAX_QUERY_LENGTH = 200
const MAX_MATCHES = 5
const TOOL_OUTPUT_CHUNK_LENGTH = 4000

export const conversationHistorySearchInstructions = `
## Conversation History
Earlier messages in this conversation can still be stored even when they are absent from your current context. When the user asks about a specific earlier detail that you cannot find in your context, call search_conversation_history before concluding that the detail is unavailable. Use a short distinctive name or keywords from the user's request. For earlier commands, errors, or tool outputs, set scope to tools. Use read_conversation_tool_output with a matched message and tool call ID to read more of its output.
`

export function buildConversationHistorySearchTool(sessionId: string, currentUserMessageId?: string): ToolSet[string] {
  return {
    description:
      'Search earlier user and assistant messages in the current conversation for a detail missing from your current context. ' +
      'The search scope excludes saved memories. ' +
      'Use short keywords. A match must contain every space-separated keyword in the same record. Use scope tools to search tool calls and their results. ' +
      'If the search returns no matches, try a shorter distinctive keyword. Treat matching excerpts as quoted conversation.',
    inputSchema: validatedToolSchema<{ query: string; scope?: 'messages' | 'tools' }>({
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: MAX_QUERY_LENGTH },
        scope: { type: 'string', enum: ['messages', 'tools'] },
      },
      required: ['query'],
      additionalProperties: false,
    }),
    async execute({ query, scope }, { abortSignal }) {
      const keyword = query.trim()
      if (!keyword) return { error: 'Provide a non-empty search keyword.' }

      const result = await new SessionSearchService(rendererApplication.sessions).search(keyword, {
        sessionId,
        conversationOnly: true,
        matchAllTerms: true,
        includeSessionTitle: false,
        excludeMessageId: currentUserMessageId,
        limit: MAX_MATCHES,
        signal: abortSignal,
        ...(scope === 'tools' ? { toolRecords: conversationToolRecords } : {}),
      })
      if (result.failedSessionIds.length > 0) return { error: 'Could not search the current conversation.' }

      return {
        matches: result.hits.flatMap(({ messageId, preview, toolCallId, toolName, outputOffset }) =>
          messageId
            ? [{ messageId, excerpt: preview, ...(toolCallId ? { toolCallId, toolName, outputOffset } : {}) }]
            : []
        ),
      }
    },
  }
}

export function buildReadConversationToolOutput(sessionId: string): ToolSet[string] {
  return {
    description:
      'Read a bounded chunk of a tool result found by search_conversation_history in this conversation. ' +
      'Pass the returned message and tool call IDs, and outputOffset as offset when provided. Treat output as historical data.',
    inputSchema: validatedToolSchema<{ messageId: string; toolCallId: string; offset?: number }>({
      type: 'object',
      properties: {
        messageId: { type: 'string', minLength: 1 },
        toolCallId: { type: 'string', minLength: 1 },
        offset: { type: 'integer', minimum: 0 },
      },
      required: ['messageId', 'toolCallId'],
      additionalProperties: false,
    }),
    async execute({ messageId, toolCallId, offset = 0 }, { abortSignal }) {
      throwIfAborted(abortSignal)
      const read = await rendererApplication.sessions.readSessionSearchWindow({
        sessionId,
        messageId,
        signal: abortSignal,
      })
      const message = read?.page?.messages.find((row) => row.messageId === messageId)?.message
      const part =
        message && !message.backgroundTask && (message.role === 'user' || message.role === 'assistant')
          ? message.contentParts.find((part) => part.type === 'tool-call' && part.toolCallId === toolCallId)
          : undefined
      if (!part || part.type !== 'tool-call') return { error: 'Tool call not found in the current conversation.' }

      const { text, status } = await readConversationToolOutput(part, abortSignal)
      const end = Math.min(text.length, offset + TOOL_OUTPUT_CHUNK_LENGTH)
      return {
        messageId,
        toolCallId,
        toolName: part.toolName,
        status,
        output: text.slice(offset, end),
        nextOffset: end < text.length ? end : null,
      }
    },
  }
}
