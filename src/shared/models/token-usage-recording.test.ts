import type { LanguageModelV4StreamPart, LanguageModelV4Usage } from '@ai-sdk/provider'
import type { ModelMessage } from 'ai'
import { convertArrayToReadableStream, MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it, vi } from 'vitest'
import type { ProviderModelInfo } from '../types'
import type { ModelDependencies } from '../types/adapters'
import AbstractAISDKModel from './abstract-ai-sdk'
import type { TokenUsageEvent } from './token-usage-recording'

const usage: LanguageModelV4Usage = {
  inputTokens: { total: 1200, noCache: 200, cacheRead: 1000, cacheWrite: undefined },
  outputTokens: { total: 300, text: 220, reasoning: 80 },
}
const unreported: LanguageModelV4Usage = {
  inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: undefined, text: undefined, reasoning: undefined },
}
const messages: ModelMessage[] = [{ role: 'user', content: 'Hello' }]

function streamWith(finishUsage: LanguageModelV4Usage | null) {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: convertArrayToReadableStream<LanguageModelV4StreamPart>([
        { type: 'text-start', id: 't' },
        { type: 'text-delta', id: 't', delta: 'Hi' },
        { type: 'text-end', id: 't' },
        ...(finishUsage
          ? [
              {
                type: 'finish' as const,
                usage: finishUsage,
                finishReason: { unified: 'stop' as const, raw: 'stop' },
              },
            ]
          : []),
      ]),
    }),
  })
}

class UsageTestModel extends AbstractAISDKModel {
  constructor(
    private readonly model: MockLanguageModelV4,
    events: TokenUsageEvent[],
    modelInfo: Partial<ProviderModelInfo> = {},
    stream = true
  ) {
    super({ model: { modelId: 'gpt-test', type: 'chat', providerId: 'openai', ...modelInfo }, stream }, {
      request: { apiRequest: vi.fn(), fetchWithOptions: vi.fn() },
      storage: { saveImage: vi.fn(), getImage: vi.fn() },
      sentry: { captureException: vi.fn(), withScope: vi.fn() },
      getRemoteConfig: vi.fn(),
      tokenUsage: { record: (event) => events.push(event) },
    } satisfies ModelDependencies)
  }

  protected getProvider() {
    return { languageModel: () => this.model }
  }

  protected getChatModel() {
    return this.model
  }
}

async function drain(stream: AsyncGenerator<unknown>) {
  const parts: unknown[] = []
  for await (const part of stream) parts.push(part)
  return parts
}

describe('token usage recording', () => {
  it('records the provider, model, scenario and usage of a one-shot call', async () => {
    const events: TokenUsageEvent[] = []
    await new UsageTestModel(streamWith(usage), events).chat(messages, { scenario: 'naming' })
    expect(events).toEqual([
      {
        providerId: 'openai',
        modelId: 'gpt-test',
        callType: 'naming',
        usage: { inputTokens: 1200, outputTokens: 300, reasoningTokens: 80, cachedInputTokens: 1000 },
      },
    ])
  })

  it('records a non-streaming request', async () => {
    const events: TokenUsageEvent[] = []
    const model = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [{ type: 'text', text: 'Whole answer' }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage,
        warnings: [],
      }),
    })
    await new UsageTestModel(model, events, { apiStyle: 'openai' }, false).chat(messages, {})
    expect(events).toMatchObject([{ callType: 'chat', usage: { inputTokens: 1200, outputTokens: 300 } }])
  })

  it('classifies streamed chat and agent requests', async () => {
    const events: TokenUsageEvent[] = []
    await drain(new UsageTestModel(streamWith(usage), events).chatStream(messages, {}))
    await drain(new UsageTestModel(streamWith(usage), events).chatStream(messages, { agentMode: true }))
    expect(events.map((event) => event.callType)).toEqual(['chat', 'agent'])
  })

  it('counts a response without usage data as unreported', async () => {
    const events: TokenUsageEvent[] = []
    await new UsageTestModel(streamWith(unreported), events).chat(messages, {})
    expect(events).toEqual([{ providerId: 'openai', modelId: 'gpt-test', callType: 'chat', usage: undefined }])
  })

  it('records nothing when the stream ends before it finishes', async () => {
    const events: TokenUsageEvent[] = []
    await drain(new UsageTestModel(streamWith(null), events).chatStream(messages, {}))
    expect(events).toEqual([])
  })

  it('records nothing for a model without a provider', async () => {
    const events: TokenUsageEvent[] = []
    await new UsageTestModel(streamWith(usage), events, { providerId: undefined }).chat(messages, {})
    expect(events).toEqual([])
  })
})
