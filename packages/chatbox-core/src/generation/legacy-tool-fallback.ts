import { IncompleteGenerationError } from '@shared/models/errors'
import type { ModelInterface } from '@shared/models/types'
import type { Message, MessageContentToolCallPart } from '@shared/types'

export interface LegacyWebSearchResult {
  title: string
  snippet: string
  link: string
}

export interface LegacyKnowledgeBaseSearchResult {
  id: number | string
  score: number
  text: string
  fileId: number
  filename: string
  mimeType: string
  chunkIndex: number
}

export type LegacyCombinedSearchResult =
  | {
      query: string
      searchResults: LegacyKnowledgeBaseSearchResult[]
      type: 'knowledge_base'
    }
  | {
      query: string
      searchResults: LegacyWebSearchResult[]
      type: 'web'
    }
  | {
      query: string
      searchResults: never[]
      type: 'none'
    }

export interface LegacyToolFallbackOptions {
  sessionId: string
  model: ModelInterface
  promptMsgs: Message[]
  knowledgeBases: Array<{ id: number; name?: string }> | undefined
  webBrowsing: boolean
  signal: AbortSignal
}

export interface LegacyToolFallbackDependencies {
  combinedSearchByPromptEngineering: (
    model: ModelInterface,
    messages: Message[],
    knowledgeBaseIds: number[],
    sessionId: string,
    signal: AbortSignal
  ) => Promise<LegacyCombinedSearchResult>
  knowledgeBaseSearchByPromptEngineering: (
    model: ModelInterface,
    messages: Message[],
    knowledgeBaseIds: number[],
    sessionId: string
  ) => Promise<{
    query: string
    searchResults: LegacyKnowledgeBaseSearchResult[]
  }>
  searchByPromptEngineering: (
    model: ModelInterface,
    messages: Message[],
    sessionId: string,
    signal: AbortSignal
  ) => Promise<{
    query: string
    searchResults: LegacyWebSearchResult[]
  }>
  constructMessagesWithKnowledgeBaseResults: (
    messages: Message[],
    searchResults: LegacyKnowledgeBaseSearchResult[]
  ) => Message[]
  constructMessagesWithSearchResults: (messages: Message[], searchResults: LegacyWebSearchResult[]) => Message[]
  createUniqueId: () => string
}

export interface LegacyToolFallbackResult {
  promptMsgs: Message[]
  fallbackToolCallPart: MessageContentToolCallPart | undefined
}

/**
 * Applies the legacy prompt-engineering fallback without owning any host
 * services. Search, knowledge-base access, prompt construction and identifier
 * generation are supplied by the runtime adapter. A planning reply that stops
 * early skips the search, and the answer is generated from the original prompt.
 */
export async function applyLegacyToolFallback(
  options: LegacyToolFallbackOptions,
  dependencies: LegacyToolFallbackDependencies
): Promise<LegacyToolFallbackResult> {
  try {
    return await planLegacyToolFallback(options, dependencies)
  } catch (error) {
    if (error instanceof IncompleteGenerationError) {
      return { promptMsgs: options.promptMsgs, fallbackToolCallPart: undefined }
    }
    throw error
  }
}

async function planLegacyToolFallback(
  options: LegacyToolFallbackOptions,
  dependencies: LegacyToolFallbackDependencies
): Promise<LegacyToolFallbackResult> {
  const { model, signal } = options
  let { promptMsgs } = options
  let fallbackToolCallPart: MessageContentToolCallPart | undefined

  const kbIds = options.knowledgeBases?.map((kb) => kb.id).filter((id) => Number.isInteger(id) && id > 0) ?? []
  const kbNotSupported = kbIds.length > 0 && !model.isSupportToolUse('knowledge-base')
  const webNotSupported = options.webBrowsing && !model.isSupportToolUse('web-browsing')

  if (!kbNotSupported && !webNotSupported) {
    return { promptMsgs, fallbackToolCallPart }
  }

  if (kbNotSupported && webNotSupported && kbIds.length > 0) {
    const callResult = await dependencies.combinedSearchByPromptEngineering(
      model,
      promptMsgs,
      kbIds,
      options.sessionId,
      signal
    )
    if (callResult.searchResults.length && callResult.type !== 'none') {
      const isKnowledgeBase = callResult.type === 'knowledge_base'
      const toolName = isKnowledgeBase ? 'knowledge_base' : 'web_search'
      fallbackToolCallPart = {
        type: 'tool-call',
        state: 'result',
        toolCallId: `${toolName}_${dependencies.createUniqueId()}`,
        toolName,
        args: isKnowledgeBase ? { command: 'search', query: callResult.query } : { query: callResult.query },
        result: callResult,
      }
      promptMsgs =
        callResult.type === 'knowledge_base'
          ? dependencies.constructMessagesWithKnowledgeBaseResults(promptMsgs, callResult.searchResults)
          : dependencies.constructMessagesWithSearchResults(promptMsgs, callResult.searchResults)
    }
  } else if (kbNotSupported && kbIds.length > 0) {
    const callResult = await dependencies.knowledgeBaseSearchByPromptEngineering(
      model,
      promptMsgs,
      kbIds,
      options.sessionId
    )
    if (callResult.searchResults.length) {
      fallbackToolCallPart = {
        type: 'tool-call',
        state: 'result',
        toolCallId: `knowledge_base_${dependencies.createUniqueId()}`,
        toolName: 'knowledge_base',
        args: { command: 'search', query: callResult.query },
        result: callResult,
      }
      promptMsgs = dependencies.constructMessagesWithKnowledgeBaseResults(promptMsgs, callResult.searchResults)
    }
  } else if (webNotSupported) {
    const callResult = await dependencies.searchByPromptEngineering(model, promptMsgs, options.sessionId, signal)
    if (callResult.searchResults.length) {
      fallbackToolCallPart = {
        type: 'tool-call',
        state: 'result',
        toolCallId: `web_search_${dependencies.createUniqueId()}`,
        toolName: 'web_search',
        args: { query: callResult.query },
        result: callResult,
      }
      promptMsgs = dependencies.constructMessagesWithSearchResults(promptMsgs, callResult.searchResults)
    }
  }

  return { promptMsgs, fallbackToolCallPart }
}
