import type { ImageModelV4, LanguageModelV4, LanguageModelV4CallOptions } from '@ai-sdk/provider'
import { jsonSchema, type ModelMessage, type PrepareStepFunction, type Provider, type ToolSet } from 'ai'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelDependencies } from '../types/adapters'
import type { SentryScope } from '../utils/sentry_adapter'
import AbstractAISDKModel, { isRetryableStatusError } from './abstract-ai-sdk'
import { ApiError, ChatboxAIAPIError, IncompleteGenerationError, MidStreamApiError } from './errors'
import type { CallChatCompletionOptions, CallSettings } from './types'

const aiMocks = vi.hoisted(() => ({
  generateImage: vi.fn(),
  streamText: vi.fn(),
}))

vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>()
  return {
    ...actual,
    generateImage: aiMocks.generateImage,
    streamText: aiMocks.streamText,
  }
})

const languageModel: LanguageModelV4 = {
  specificationVersion: 'v4',
  provider: 'test',
  modelId: 'test-model',
  supportedUrls: {},
  doGenerate: vi.fn(),
  doStream: vi.fn(),
}

const imageModel: ImageModelV4 = {
  specificationVersion: 'v4',
  provider: 'test',
  modelId: 'test-image-model',
  maxImagesPerCall: 1,
  doGenerate: vi.fn(),
}

class TestModel extends AbstractAISDKModel {
  public callSettings: CallSettings = {}

  protected getProvider(
    _options: CallChatCompletionOptions
  ): Pick<Provider, 'languageModel'> & Partial<Pick<Provider, 'embeddingModel' | 'imageModel'>> {
    return {
      languageModel: () => languageModel,
    }
  }

  protected getChatModel(_options: CallChatCompletionOptions): LanguageModelV4 {
    return languageModel
  }

  protected override getCallSettings(): CallSettings {
    return this.callSettings
  }
}

class TestImageModel extends TestModel {
  protected getImageModel() {
    return imageModel
  }
}

function createDependencies(): ModelDependencies {
  return {
    request: {
      apiRequest: vi.fn(),
      fetchWithOptions: vi.fn(),
    },
    storage: {
      saveImage: vi.fn(),
      getImage: vi.fn(),
    },
    sentry: {
      captureException: vi.fn(),
      withScope: vi.fn((callback: (scope: SentryScope) => void) =>
        callback({
          setTag: vi.fn(),
          setExtra: vi.fn(),
        })
      ),
    },
    getRemoteConfig: vi.fn(() => ({})),
  }
}

function createModel(modelId = 'test-model', callSettings: CallSettings = {}): TestModel {
  const model = new TestModel(
    {
      model: {
        modelId,
        type: 'chat',
        capabilities: ['tool_use'],
      },
    },
    createDependencies()
  )
  model.callSettings = callSettings
  return model
}

function mockEmptyStream(): void {
  aiMocks.streamText.mockReturnValue({
    stream: {
      [Symbol.asyncIterator]() {
        return { next: () => Promise.resolve({ done: true as const, value: undefined }) }
      },
    },
    totalUsage: Promise.resolve({ inputTokens: 0, outputTokens: 0, totalTokens: 0 }),
    finishReason: Promise.resolve('stop'),
  })
}

describe('AbstractAISDKModel max output tokens', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockEmptyStream()
  })

  it.each([0, -1, 0.5, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'omits invalid maxOutputTokens %s before calling the AI SDK',
    async (maxOutputTokens) => {
      const model = createModel('test-model', { maxOutputTokens })

      await model.chatStream([], {}).next()

      const sdkCallSettings = aiMocks.streamText.mock.calls[0]?.[0]
      expect(sdkCallSettings).toBeDefined()
      expect(sdkCallSettings).not.toHaveProperty('maxOutputTokens')
    }
  )

  it.each([undefined, 1, 4096])('preserves valid maxOutputTokens %s', async (maxOutputTokens) => {
    const model = createModel('test-model', { maxOutputTokens })

    await model.chatStream([], {}).next()

    expect(aiMocks.streamText.mock.calls[0]?.[0]?.maxOutputTokens).toBe(maxOutputTokens)
  })
})

function createImageModel(): TestImageModel {
  return new TestImageModel(
    {
      model: {
        modelId: 'test-image-model',
        type: 'image',
      },
    },
    createDependencies()
  )
}

describe('AbstractAISDKModel image generation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('forwards the selected aspect ratio to the image model', async () => {
    aiMocks.generateImage.mockResolvedValue({ images: [] })

    await createImageModel().paint({
      prompt: 'wide landscape',
      num: 1,
      aspectRatio: '16:9',
    })

    expect(aiMocks.generateImage).toHaveBeenCalledWith(
      expect.objectContaining({
        model: imageModel,
        prompt: 'wide landscape',
        n: 1,
        aspectRatio: '16:9',
      })
    )
  })
})

describe('AbstractAISDKModel tool errors', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('creates an error tool-call part with provider metadata when no call chunk preceded the error', async () => {
    const providerMetadata = { google: { thoughtSignature: 'signature-1' } }
    aiMocks.streamText.mockReturnValue({
      stream: (async function* () {
        yield {
          type: 'tool-error',
          toolCallId: 'tc1',
          toolName: 'code_execution',
          input: '{"code":"console.log(1)",',
          error: new Error('Invalid JSON'),
          providerMetadata,
          providerExecuted: true,
          dynamic: true,
        }
      })(),
      totalUsage: Promise.resolve({ inputTokens: 0, outputTokens: 0, totalTokens: 0 }),
      finishReason: Promise.resolve('stop'),
    })

    const result = await createModel().chat([], {})

    expect(result.contentParts).toHaveLength(1)
    expect(result.contentParts[0]).toMatchObject({
      type: 'tool-call',
      state: 'error',
      toolCallId: 'tc1',
      toolName: 'code_execution',
      args: '{"code":"console.log(1)",',
      providerMetadata,
      providerExecuted: true,
      result: {
        error: {
          name: 'Error',
          message: 'Invalid JSON',
        },
        input: '{"code":"console.log(1)",',
        toolName: 'code_execution',
      },
    })
  })

  it('stores error metadata on the result side when the call part already exists', async () => {
    const callMetadata = { google: { thoughtSignature: 'signature-1' } }
    const errorMetadata = { google: { errorDetail: 'detail-1' } }
    aiMocks.streamText.mockReturnValue({
      stream: (async function* () {
        yield {
          type: 'tool-call',
          toolCallId: 'tc1',
          toolName: 'code_execution',
          input: { code: 'throw new Error()' },
          providerMetadata: callMetadata,
          providerExecuted: true,
          dynamic: true,
        }
        yield {
          type: 'tool-error',
          toolCallId: 'tc1',
          toolName: 'code_execution',
          input: { code: 'throw new Error()' },
          error: new Error('Execution failed'),
          providerMetadata: errorMetadata,
          providerExecuted: true,
          dynamic: true,
        }
      })(),
      totalUsage: Promise.resolve({ inputTokens: 0, outputTokens: 0, totalTokens: 0 }),
      finishReason: Promise.resolve('stop'),
    })

    const result = await createModel().chat([], {})

    expect(result.contentParts[0]).toMatchObject({
      type: 'tool-call',
      state: 'error',
      providerMetadata: callMetadata,
      resultProviderMetadata: errorMetadata,
    })
  })

  it('preserves a Chatbox AI error code for actionable tool guidance', async () => {
    const error = ChatboxAIAPIError.fromCodeName(
      'chatbox_search_license_key_required',
      'chatbox_search_license_key_required'
    )
    aiMocks.streamText.mockReturnValue({
      stream: (async function* () {
        yield {
          type: 'tool-error',
          toolCallId: 'tc1',
          toolName: 'web_search',
          input: { query: 'weather' },
          error,
          dynamic: true,
        }
      })(),
      totalUsage: Promise.resolve({ inputTokens: 0, outputTokens: 0, totalTokens: 0 }),
      finishReason: Promise.resolve('stop'),
    })

    const result = await createModel().chat([], {})

    expect(result.contentParts[0]).toMatchObject({
      state: 'error',
      result: {
        errorCode: 20024,
        error: { errorCode: 20024 },
      },
    })
  })
})

describe('AbstractAISDKModel completed response normalization', () => {
  it('applies model-specific normalization independently of the transport provider', () => {
    const model = createModel('deepseek/deepseek-v4-pro')
    const parts = [{ type: 'reasoning' as const, text: 'Recovered answer' }]

    expect(model.normalizeCompletedResponse(parts, 'stop')).toEqual([{ type: 'text', text: 'Recovered answer' }])
  })

  it('normalizes the completed direct chat result and its final callback update', async () => {
    const onResultChange = vi.fn()
    aiMocks.streamText.mockReturnValue({
      stream: (function* () {
        yield { type: 'reasoning-delta', text: 'Recovered answer' }
      })(),
      totalUsage: Promise.resolve({ inputTokens: 10, outputTokens: 20, totalTokens: 30 }),
      finishReason: Promise.resolve('stop'),
    })

    const result = await createModel('deepseek/deepseek-v4-pro').chat([], { onResultChange })

    expect(result).toMatchObject({
      contentParts: [{ type: 'text', text: 'Recovered answer' }],
      finishReason: 'stop',
    })
    expect(onResultChange).toHaveBeenLastCalledWith({
      contentParts: [{ type: 'text', text: 'Recovered answer' }],
      tokenCount: 20,
      tokensUsed: 30,
    })
  })
})

describe('AbstractAISDKModel chat finish reasons', () => {
  function mockFinish(finishReason: string): void {
    aiMocks.streamText.mockReturnValue({
      stream: (function* () {
        yield { type: 'text-delta', text: 'Only the first half' }
      })(),
      totalUsage: Promise.resolve({ inputTokens: 1, outputTokens: 1, totalTokens: 2 }),
      finishReason: Promise.resolve(finishReason),
    })
  }

  it.each(['content-filter', 'error'] as const)('rejects a reply that ended with %s', async (finishReason) => {
    mockFinish(finishReason)

    const result = createModel().chat([], {})

    await expect(result).rejects.toBeInstanceOf(IncompleteGenerationError)
    await expect(result).rejects.toMatchObject({ finishReason })
  })

  it.each(['stop', 'length'])('returns a reply that ended with %s', async (finishReason) => {
    mockFinish(finishReason)

    await expect(createModel().chat([], {})).resolves.toMatchObject({
      contentParts: [{ type: 'text', text: 'Only the first half' }],
      finishReason,
    })
  })
})

describe('AbstractAISDKModel unsupported image errors', () => {
  it.each([
    { source: 'value', chatboxAIFirst: true, code: 20013 },
    { source: 'value', chatboxAIFirst: false, code: 20014 },
    { source: 'promise', chatboxAIFirst: true, code: 20013 },
    { source: 'promise', chatboxAIFirst: false, code: 20014 },
  ])('uses remote config returned as a $source when chatboxAIFirst is $chatboxAIFirst', async (testCase) => {
    const config = { setting_chatboxai_first: testCase.chatboxAIFirst }
    const model = new TestModel(
      { model: { modelId: 'test-model', type: 'chat' } },
      {
        ...createDependencies(),
        getRemoteConfig: () => (testCase.source === 'promise' ? Promise.resolve(config) : config),
      }
    )
    aiMocks.streamText.mockImplementationOnce(() => {
      throw new ApiError('Invalid content type. image_url is only supported by certain models.')
    })

    const result = model.chat([], {})

    await expect(result).rejects.toBeInstanceOf(ChatboxAIAPIError)
    await expect(result).rejects.toMatchObject({ code: testCase.code })
  })
})

describe('AbstractAISDKModel chatStream closure', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it.each(['mobile', 'desktop', 'web', undefined] as const)(
    'disables SDK tracing for both streaming entry points on %s hosts',
    async (platformType) => {
      mockEmptyStream()
      const model = new TestModel(
        { model: { modelId: 'test-model', type: 'chat' } },
        { ...createDependencies(), platformType }
      )
      await model.chatStream([], {}).next()
      await model.chat([], {})
      expect(aiMocks.streamText).toHaveBeenCalledTimes(2)
      for (const [options] of aiMocks.streamText.mock.calls) {
        expect(options.telemetry).toEqual({ isEnabled: false })
      }
    }
  )

  it('closes the underlying provider stream when the consumer closes chatStream early', async () => {
    // Consumers close chatStream early on Stop drains and chunk-processing failures;
    // that closure must propagate to the SDK stream so provider/tool work stops too.
    let providerStreamClosed = false
    aiMocks.streamText.mockReturnValue({
      stream: (async function* () {
        try {
          yield { type: 'text-delta', id: 't1', text: 'hello' }
          yield { type: 'text-delta', id: 't1', text: ' world' }
          yield { type: 'finish', finishReason: 'stop' }
        } finally {
          providerStreamClosed = true
        }
      })(),
      totalUsage: Promise.resolve({ inputTokens: 0, outputTokens: 0, totalTokens: 0 }),
      finishReason: Promise.resolve('stop'),
    })

    const stream = createModel().chatStream([], {})
    const first = await stream.next()
    expect(first.done).toBe(false)

    await stream.return(undefined)
    expect(providerStreamClosed).toBe(true)
  })

  it.each(['close', 'resume'] as const)(
    'handles an aborted prefetched read while the consumer is paused before %s',
    async (action) => {
      const abortError = new Error('provider aborted')
      let rejectPrefetch: (error: Error) => void = () => {}
      const prefetch = new Promise<IteratorResult<unknown>>((_resolve, reject) => {
        rejectPrefetch = reject
      })
      const providerReturn = vi.fn(async () => ({ done: true as const, value: undefined }))
      aiMocks.streamText.mockReturnValue({
        stream: {
          [Symbol.asyncIterator]() {
            let firstRead = true
            return {
              next() {
                if (!firstRead) return prefetch
                firstRead = false
                return Promise.resolve({ done: false, value: { type: 'text-delta', id: 't1', text: 'hello' } })
              },
              return: providerReturn,
            }
          },
        },
      })
      const unhandled: unknown[] = []
      const onUnhandled = (error: unknown) => unhandled.push(error)
      process.on('unhandledRejection', onUnhandled)
      const stream = createModel().chatStream([], {})
      try {
        expect((await stream.next()).value).toMatchObject({ type: 'text-delta', text: 'hello' })
        rejectPrefetch(abortError)
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
        if (action === 'close') await stream.return(undefined)
        else await expect(stream.next()).rejects.toBe(abortError)
        expect(unhandled).toEqual([])
        expect(providerReturn).toHaveBeenCalledOnce()
      } finally {
        process.off('unhandledRejection', onUnhandled)
        await stream.return(undefined)
      }
    }
  )

  it('awaits the resolved-request checkpoint before the provider stream starts', async () => {
    const checkpointError = new Error('checkpoint failed')
    const onRequestResolved = vi.fn(() => Promise.reject(checkpointError))
    const providerStarted = vi.fn()
    const effectiveMessages: ModelMessage[] = [{ role: 'user', content: 'steered' }]
    const tools: ToolSet = {
      tool_a: { inputSchema: jsonSchema({ type: 'object' }) },
      tool_b: { inputSchema: jsonSchema({ type: 'object' }) },
    }
    aiMocks.streamText.mockImplementation((options: { prepareStep?: PrepareStepFunction<ToolSet> }) => ({
      stream: (async function* () {
        await options.prepareStep?.({
          steps: [],
          stepNumber: 0,
          model: languageModel,
          messages: [{ role: 'user', content: 'original' }],
          initialMessages: [{ role: 'user', content: 'original' }],
          responseMessages: [],
          instructions: undefined,
          initialInstructions: undefined,
          toolsContext: {},
          runtimeContext: {},
        })
        providerStarted()
        yield* []
      })(),
      totalUsage: Promise.resolve({ inputTokens: 0, outputTokens: 0, totalTokens: 0 }),
      finishReason: Promise.resolve('stop'),
    }))

    const stream = createModel().chatStream([], {
      tools,
      prepareStep: () => ({ messages: effectiveMessages, activeTools: ['tool_b'] }),
      onRequestResolved,
    })

    await expect(stream.next()).rejects.toBe(checkpointError)
    expect(onRequestResolved).toHaveBeenCalledWith({
      callSettings: {},
      modelMessages: effectiveMessages,
      tools: { tool_b: tools.tool_b },
      stream: true,
    })
    expect(providerStarted).not.toHaveBeenCalled()
  })

  it('resolves the request for every provider step', async () => {
    const order: string[] = []
    vi.mocked(languageModel.doStream).mockImplementation(() => {
      order.push('provider')
      return Promise.resolve({ stream: new ReadableStream() })
    })
    aiMocks.streamText.mockImplementation(
      (options: { model: LanguageModelV4; prepareStep?: PrepareStepFunction<ToolSet> }) => ({
        stream: (async function* () {
          for (const stepNumber of [0, 1]) {
            await options.prepareStep?.({
              steps: [],
              stepNumber,
              model: languageModel,
              messages: [{ role: 'user', content: `step-${stepNumber}` }],
              initialMessages: [{ role: 'user', content: `step-${stepNumber}` }],
              responseMessages: [],
              instructions: undefined,
              initialInstructions: undefined,
              toolsContext: {},
              runtimeContext: {},
            })
            await options.model.doStream({ prompt: [] } as LanguageModelV4CallOptions)
          }
          yield* []
        })(),
        totalUsage: Promise.resolve({ inputTokens: 0, outputTokens: 0, totalTokens: 0 }),
        finishReason: Promise.resolve('stop'),
      })
    )

    const stream = createModel().chatStream([], {
      onRequestResolved: ({ modelMessages }) => {
        order.push(`checkpoint:${String(modelMessages[0]?.content)}`)
      },
    })

    await stream.next()

    expect(order).toEqual(['checkpoint:step-0', 'provider', 'checkpoint:step-1', 'provider'])
  })
})

describe('isRetryableStatusError', () => {
  it('never retries MidStreamApiError regardless of status code', () => {
    expect(isRetryableStatusError(new MidStreamApiError('shutdown', '{"error":{}}', 503))).toBe(false)
    expect(isRetryableStatusError(new MidStreamApiError('rate limited', undefined, 429))).toBe(false)
  })

  it('retries plain ApiError with retryable status codes', () => {
    expect(isRetryableStatusError(new ApiError('unavailable', undefined, 503))).toBe(true)
    expect(isRetryableStatusError(new ApiError('rate limited', undefined, 429))).toBe(true)
    expect(isRetryableStatusError(new ApiError('bad request', undefined, 400))).toBe(false)
    expect(isRetryableStatusError(new ApiError('no status'))).toBe(false)
  })

  it('retries plain objects with a retryable statusCode', () => {
    expect(isRetryableStatusError({ statusCode: 502 })).toBe(true)
    expect(isRetryableStatusError({ statusCode: 401 })).toBe(false)
    expect(isRetryableStatusError(new Error('nope'))).toBe(false)
  })
})
