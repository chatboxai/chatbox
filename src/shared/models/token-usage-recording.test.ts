import { OpenAICompatibleChatLanguageModel } from '@ai-sdk/openai-compatible'
import type { LanguageModelV4StreamPart, LanguageModelV4Usage } from '@ai-sdk/provider'
import type { ModelMessage } from 'ai'
import { convertArrayToReadableStream, MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it, vi } from 'vitest'
import type { ProviderModelInfo } from '../types'
import type { ModelDependencies } from '../types/adapters'
import AbstractAISDKModel from './abstract-ai-sdk'
import { type TokenUsageEvent, toReportedUsage } from './token-usage-recording'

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
        usage: {
          inputTokens: 1200,
          outputTokens: 300,
          reasoningTokens: 80,
          cachedInputTokens: 1000,
          cacheWriteTokens: undefined,
        },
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

  it('counts a stream that ends before it finishes as a request without token data', async () => {
    const events: TokenUsageEvent[] = []
    await drain(new UsageTestModel(streamWith(null), events).chatStream(messages, {})).catch(() => undefined)
    expect(events.length).toBeGreaterThan(0)
    expect(events.every((event) => event.usage === undefined)).toBe(true)
  })

  it('counts a rejected request as a request without token data', async () => {
    const events: TokenUsageEvent[] = []
    const model = new MockLanguageModelV4({
      doStream: async () => {
        throw new Error('HTTP 401')
      },
    })
    await expect(new UsageTestModel(model, events).chat(messages, { scenario: 'naming' })).rejects.toThrow()
    expect(events.length).toBeGreaterThan(0)
    expect(events.every((event) => event.callType === 'naming' && event.usage === undefined)).toBe(true)
  })

  it('counts a cancelled stream as a request without token data', async () => {
    const events: TokenUsageEvent[] = []
    const controller = new AbortController()
    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: new ReadableStream<LanguageModelV4StreamPart>({
          start(stream) {
            stream.enqueue({ type: 'text-start', id: 't' })
            stream.enqueue({ type: 'text-delta', id: 't', delta: 'Hi' })
          },
        }),
      }),
    })
    const stream = new UsageTestModel(model, events).chatStream(messages, { signal: controller.signal })
    for (;;) {
      const next = await stream.next()
      if (next.done || (next.value as { type?: string }).type === 'text-delta') break
    }
    expect(events).toEqual([])
    controller.abort()
    expect(events).toEqual([{ providerId: 'openai', modelId: 'gpt-test', callType: 'chat', usage: undefined }])
  })

  it('records nothing for a model without a provider', async () => {
    const events: TokenUsageEvent[] = []
    await new UsageTestModel(streamWith(usage), events, { providerId: undefined }).chat(messages, {})
    expect(events).toEqual([])
  })
})

describe('reported usage parsing', () => {
  const empty: LanguageModelV4Usage = unreported

  it('reads cache writes reported by the SDK', () => {
    expect(
      toReportedUsage({
        inputTokens: { total: 1000, noCache: 100, cacheRead: 600, cacheWrite: 300 },
        outputTokens: { total: 50, text: 50, reasoning: undefined },
      })
    ).toEqual({
      inputTokens: 1000,
      outputTokens: 50,
      reasoningTokens: undefined,
      cachedInputTokens: 600,
      cacheWriteTokens: 300,
    })
  })

  it('falls back to Anthropic raw fields, including cache_creation_input_tokens', () => {
    expect(
      toReportedUsage({
        ...empty,
        raw: { input_tokens: 100, cache_read_input_tokens: 700, cache_creation_input_tokens: 200, output_tokens: 40 },
      })
    ).toEqual({
      inputTokens: 1000,
      outputTokens: 40,
      reasoningTokens: undefined,
      cachedInputTokens: 700,
      cacheWriteTokens: 200,
    })
  })

  it('falls back to OpenAI-compatible raw fields, including cache_write_tokens', () => {
    expect(
      toReportedUsage({
        ...empty,
        raw: {
          prompt_tokens: 900,
          completion_tokens: 30,
          prompt_tokens_details: { cached_tokens: 500, cache_write_tokens: 100 },
          completion_tokens_details: { reasoning_tokens: 12 },
        },
      })
    ).toEqual({
      inputTokens: 900,
      outputTokens: 30,
      reasoningTokens: 12,
      cachedInputTokens: 500,
      cacheWriteTokens: 100,
    })
  })

  it('treats a Gemini response without cached content as zero cache reads', () => {
    expect(
      toReportedUsage({ ...empty, raw: { promptTokenCount: 80, candidatesTokenCount: 20, thoughtsTokenCount: 5 } })
    ).toEqual({
      inputTokens: 80,
      outputTokens: 25,
      reasoningTokens: 5,
      cachedInputTokens: 0,
      cacheWriteTokens: undefined,
    })
  })

  it('drops cache counts larger than the input', () => {
    expect(
      toReportedUsage({
        inputTokens: { total: 100, noCache: undefined, cacheRead: 150, cacheWrite: 20 },
        outputTokens: { total: 10, text: 10, reasoning: undefined },
      })
    ).toMatchObject({ inputTokens: 100, cachedInputTokens: undefined, cacheWriteTokens: 20 })
    expect(
      toReportedUsage({
        inputTokens: { total: 100, noCache: undefined, cacheRead: 90, cacheWrite: 20 },
        outputTokens: { total: 10, text: 10, reasoning: undefined },
      })
    ).toMatchObject({ cachedInputTokens: 90, cacheWriteTokens: undefined })
  })

  it('returns nothing when neither input nor output is known', () => {
    expect(toReportedUsage(empty)).toBeUndefined()
    expect(toReportedUsage({ ...empty, raw: { unrelated: 1 } })).toBeUndefined()
  })

  describe('through the OpenAI-compatible SDK conversion', () => {
    async function reportedFor(usage: Record<string, unknown>) {
      const model = new OpenAICompatibleChatLanguageModel('test-model', {
        provider: 'custom.chat',
        url: ({ path }) => `https://example.test/v1${path}`,
        headers: () => ({}),
        fetch: async () =>
          new Response(
            JSON.stringify({
              id: 'chatcmpl-1',
              created: 0,
              model: 'test-model',
              choices: [{ index: 0, message: { role: 'assistant', content: 'Hi' }, finish_reason: 'stop' }],
              usage,
            }),
            { headers: { 'content-type': 'application/json' } }
          ),
      })
      const result = await model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }] })
      return toReportedUsage(result.usage)
    }

    it('leaves cache reads unreported when the response has no cached_tokens field', async () => {
      expect(await reportedFor({ prompt_tokens: 900, completion_tokens: 30 })).toMatchObject({
        inputTokens: 900,
        outputTokens: 30,
        cachedInputTokens: undefined,
      })
    })

    it('keeps an explicit zero cached_tokens as a reported cache miss', async () => {
      expect(
        await reportedFor({ prompt_tokens: 900, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 0 } })
      ).toMatchObject({ inputTokens: 900, cachedInputTokens: 0 })
    })

    it('keeps a positive cached_tokens count', async () => {
      expect(
        await reportedFor({ prompt_tokens: 900, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 600 } })
      ).toMatchObject({ inputTokens: 900, cachedInputTokens: 600 })
    })
  })
})
