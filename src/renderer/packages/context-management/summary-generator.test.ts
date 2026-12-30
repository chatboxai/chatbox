import type { Message } from '@shared/types'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { chatMock, createModelMock, globalSettings, remoteConfig } = vi.hoisted(() => ({
  chatMock: vi.fn(),
  createModelMock: vi.fn(),
  remoteConfig: {} as Record<string, unknown>,
  globalSettings: {} as Record<string, unknown>,
}))

vi.mock('@/adapters', () => ({ createModel: createModelMock }))
vi.mock('@/i18n/locales', () => ({ languageNameMap: { en: 'English' } }))
vi.mock('@/packages/model-calls/message-utils', () => ({
  convertToModelMessages: vi.fn(async () => [{ role: 'user', content: 'Summarize' }]),
}))
vi.mock('@shared/prompts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/prompts')>()
  return { ...actual, summarizeConversation: vi.fn(actual.summarizeConversation) }
})
vi.mock('@/stores/settingActions', () => ({ getRemoteConfig: () => remoteConfig }))
vi.mock('@/stores/settingsStore', () => ({
  settingsStore: {
    getState: () => ({
      getSettings: () => ({
        language: 'en',
        defaultChatModel: { provider: 'openai', model: 'gpt-4.1' },
        ...globalSettings,
      }),
    }),
  },
}))
vi.mock('@/utils/sentry', () => ({ reportError: vi.fn() }))
vi.mock('@/packages/model-setting-utils', () => ({
  getModelDisplayName: vi.fn(async (settings: { modelId?: string }) => `OpenAI (${settings.modelId})`),
  getMessageProviderName: vi.fn(() => 'OpenAI'),
}))

import { summarizeConversation } from '@shared/prompts'
import { generateSummaryWithStream } from './summary-generator'

describe('generateSummaryWithStream', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    delete remoteConfig.fastModel
    for (const key of Object.keys(globalSettings)) delete globalSettings[key]
    chatMock.mockResolvedValue({ contentParts: [{ type: 'text', text: 'Summary' }] })
    createModelMock.mockImplementation(async (settings: { modelId?: string }) => ({
      modelId: settings.modelId,
      isSupportVision: () => false,
      chat: chatMock,
    }))
  })

  it('passes the custom prompt to the conversation formatter', async () => {
    const messages: Message[] = [{ id: 'u1', role: 'user', contentParts: [{ type: 'text', text: 'Conversation' }] }]
    await generateSummaryWithStream({ sessionId: 's1', messages, language: 'en', prompt: 'Keep all decisions.' })
    expect(summarizeConversation).toHaveBeenCalledWith(messages, 'English', 'Keep all decisions.', undefined)
  })

  it('passes the owning session id to the model request', async () => {
    const messages: Message[] = [{ id: 'user-1', role: 'user', contentParts: [{ type: 'text', text: 'Conversation' }] }]

    await expect(
      generateSummaryWithStream({ sessionId: 'session-1', messages, language: 'en' })
    ).resolves.toMatchObject({ success: true, summary: 'Summary' })

    expect(chatMock).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ sessionId: 'session-1' }))
  })

  it.each([false, true])(
    'uses the session model for automatic compaction with fast model configured: %s',
    async (fast) => {
      if (fast) remoteConfig.fastModel = { provider: 'ollama', model: 'fast' }
      globalSettings.threadNamingModel = { provider: 'ollama', model: 'namer' }
      const sessionSettings = { provider: 'openai', modelId: 'gpt-5' } as const
      const result = await generateSummaryWithStream({
        sessionId: 'session-1',
        messages: [{ id: 'u1', role: 'user', contentParts: [{ type: 'text', text: 'Conversation' }] }],
        sessionSettings,
        useSessionModel: true,
      })

      expect(createModelMock).toHaveBeenLastCalledWith(expect.objectContaining(sessionSettings))
      expect(result.generationInfo).toMatchObject({ aiProvider: 'openai', modelId: 'gpt-5' })
    }
  )

  it('reports the model and usage of the summary request', async () => {
    chatMock.mockResolvedValue({
      contentParts: [{ type: 'text', text: 'Summary' }],
      usage: { inputTokens: 900, outputTokens: 100, totalTokens: 1000, cachedInputTokens: 600 },
      finishReason: 'stop',
    })
    const messages: Message[] = [{ id: 'user-1', role: 'user', contentParts: [{ type: 'text', text: 'Conversation' }] }]

    const result = await generateSummaryWithStream({
      sessionId: 'session-1',
      messages,
      language: 'en',
      sessionSettings: { provider: 'openai', modelId: 'gpt-5' },
    })

    expect(result.generationInfo).toEqual({
      aiProvider: 'openai',
      aiProviderName: 'OpenAI',
      model: 'OpenAI (gpt-5)',
      modelId: 'gpt-5',
      usage: { inputTokens: 900, outputTokens: 100, totalTokens: 1000, cachedInputTokens: 600 },
      finishReason: 'stop',
    })
  })

  it('turns reasoning off and caps the summary reply', async () => {
    const messages: Message[] = [{ id: 'user-1', role: 'user', contentParts: [{ type: 'text', text: 'Conversation' }] }]

    await generateSummaryWithStream({
      sessionId: 'session-1',
      messages,
      language: 'en',
      sessionSettings: { provider: 'openai', modelId: 'gpt-5', maxTokens: 32_000 },
    })

    expect(createModelMock).toHaveBeenLastCalledWith(expect.objectContaining({ modelId: 'gpt-5', maxTokens: 4096 }))
    expect(chatMock).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ providerOptions: { openai: { reasoningEffort: 'minimal', forceReasoning: true } } })
    )
  })
  it('caps the summary reply at the given summary allowance', async () => {
    const messages: Message[] = [{ id: 'user-1', role: 'user', contentParts: [{ type: 'text', text: 'Conversation' }] }]

    await generateSummaryWithStream({
      sessionId: 'session-1',
      messages,
      language: 'en',
      sessionSettings: { provider: 'openai', modelId: 'gpt-5' },
      summaryAllowanceTokens: 1_500,
    })

    expect(createModelMock).toHaveBeenLastCalledWith(expect.objectContaining({ maxTokens: 1_500 }))
    expect(summarizeConversation).toHaveBeenCalledWith(messages, 'English', undefined, 1_500)
  })

  // About 30K tokens of conversation: too large for an 8K naming model, which falls back to the session model.
  it.each([
    ['gpt-4.1', 8_192],
    ['small-namer', 128_000],
  ])('summarizes a long conversation with %s when the naming model window is %i', async (modelId, contextWindow) => {
    Object.assign(globalSettings, {
      threadNamingModel: { provider: 'ollama', model: 'small-namer' },
      providers: { ollama: { models: [{ modelId: 'small-namer', contextWindow }] } },
    })
    const messages: Message[] = Array.from({ length: 20 }, (_, index) => ({
      id: `m${index}`,
      role: index % 2 ? 'assistant' : 'user',
      contentParts: [{ type: 'text', text: 'conversation '.repeat(500) }],
    }))

    await generateSummaryWithStream({
      sessionId: 'session-1',
      messages,
      language: 'en',
      sessionSettings: { provider: 'openai', modelId: 'gpt-4.1' },
    })

    expect(createModelMock).toHaveBeenLastCalledWith(expect.objectContaining({ modelId }))
  })
})
