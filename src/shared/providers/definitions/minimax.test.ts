import { describe, expect, it, vi } from 'vitest'
import { settings as getDefaultSettings, newConfigs } from '../../defaults'
import { getModel } from '../../providers'
import type { SessionSettings, Settings } from '../../types'
import { ModelProviderEnum } from '../../types'
import type { ModelDependencies } from '../../types/adapters'
import type { SentryScope } from '../../utils/sentry_adapter'
import { MINIMAX_CN_API_HOST, MINIMAX_GLOBAL_API_HOST } from './minimax'

const mockScope: SentryScope = {
  setTag: vi.fn(),
  setExtra: vi.fn(),
}

function createDependencies(): ModelDependencies {
  return {
    request: {
      fetchWithOptions: vi.fn(),
      apiRequest: vi.fn(),
    },
    storage: {
      saveImage: vi.fn(),
      getImage: vi.fn(),
    },
    sentry: {
      captureException: vi.fn(),
      withScope: vi.fn((callback: (scope: SentryScope) => void) => callback(mockScope)),
    },
    getRemoteConfig: vi.fn(),
    platformType: 'desktop',
    oauth: {
      refreshCredential: vi.fn(),
      persistCredential: vi.fn(),
      clearCredential: vi.fn(),
    },
  }
}

function createMiniMaxModel(
  provider: ModelProviderEnum.MiniMax | ModelProviderEnum.MiniMaxCN,
  modelId: string,
  options: {
    apiHost?: string
    stream?: boolean
    oauthToken?: string
    dependencies?: ModelDependencies
  } = {}
) {
  const dependencies = options.dependencies ?? createDependencies()
  const sessionSettings: SessionSettings = {
    provider,
    modelId,
    temperature: 0.7,
    topP: 0.9,
    maxTokens: 2048,
    stream: options.stream ?? true,
  }
  const defaultSettings = getDefaultSettings()
  const globalSettings: Settings = {
    ...defaultSettings,
    providers: {
      ...defaultSettings.providers,
      [provider]: options.oauthToken
        ? {
            activeAuthMode: 'oauth',
            oauth: { accessToken: options.oauthToken },
            models: [{ modelId }],
          }
        : {
            apiKey: 'sk-minimax-test',
            apiHost: options.apiHost,
            models: [{ modelId }],
          },
    },
  }
  return {
    dependencies,
    model: getModel(sessionSettings, globalSettings, newConfigs(), dependencies),
  }
}

function sseResponse(chunks: unknown[]) {
  return new Response(`${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('')}data: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  })
}

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
  })
}

describe.each([
  [ModelProviderEnum.MiniMax, MINIMAX_GLOBAL_API_HOST],
  [ModelProviderEnum.MiniMaxCN, MINIMAX_CN_API_HOST],
] as const)('%s reasoning and endpoint behavior', (provider, defaultHost) => {
  it('preserves streamed reasoning_content alongside the final answer', async () => {
    const { model, dependencies } = createMiniMaxModel(provider, 'MiniMax-M4', { stream: true })
    const apiRequest = vi.mocked(dependencies.request.apiRequest)
    apiRequest.mockResolvedValueOnce(
      sseResponse([
        {
          id: 'chatcmpl-minimax-1',
          object: 'chat.completion.chunk',
          created: 0,
          model: 'MiniMax-M4',
          choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: 'Step 1. ' }, finish_reason: null }],
        },
        {
          id: 'chatcmpl-minimax-1',
          object: 'chat.completion.chunk',
          created: 0,
          model: 'MiniMax-M4',
          choices: [{ index: 0, delta: { reasoning_content: 'Step 2.' }, finish_reason: null }],
        },
        {
          id: 'chatcmpl-minimax-1',
          object: 'chat.completion.chunk',
          created: 0,
          model: 'MiniMax-M4',
          choices: [{ index: 0, delta: { content: 'Final answer.' }, finish_reason: null }],
        },
        {
          id: 'chatcmpl-minimax-1',
          object: 'chat.completion.chunk',
          created: 0,
          model: 'MiniMax-M4',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 4, completion_tokens: 6, total_tokens: 10 },
        },
      ])
    )

    const result = await model.chat([{ role: 'user', content: 'Solve it.' }], {})

    const request = apiRequest.mock.calls[0]?.[0]
    expect(request?.url).toBe(`${defaultHost}/chat/completions`)
    expect(JSON.parse(String(request?.body)).stream_options).toEqual({ include_usage: true })
    expect(result.contentParts).toEqual([
      expect.objectContaining({ type: 'reasoning', text: 'Step 1. Step 2.' }),
      expect.objectContaining({ type: 'text', text: 'Final answer.' }),
    ])
  })

  it('preserves non-streaming reasoning_content before the final answer', async () => {
    const { model, dependencies } = createMiniMaxModel(provider, 'MiniMax-M4', { stream: false })
    const apiRequest = vi.mocked(dependencies.request.apiRequest)
    apiRequest.mockResolvedValueOnce(
      jsonResponse({
        id: 'chatcmpl-minimax-2',
        object: 'chat.completion',
        created: 0,
        model: 'MiniMax-M4',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              reasoning_content: 'Think carefully.',
              content: 'Done.',
            },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 4, completion_tokens: 6, total_tokens: 10 },
      })
    )

    const result = await model.chat([{ role: 'user', content: 'Solve it.' }], {})

    expect(result.contentParts).toEqual([
      expect.objectContaining({ type: 'reasoning', text: 'Think carefully.' }),
      expect.objectContaining({ type: 'text', text: 'Done.' }),
    ])
  })

  it('still extracts inline <think> tags as reasoning', async () => {
    const { model, dependencies } = createMiniMaxModel(provider, 'MiniMax-M4', { stream: true })
    const apiRequest = vi.mocked(dependencies.request.apiRequest)
    apiRequest.mockResolvedValueOnce(
      sseResponse([
        {
          id: 'chatcmpl-minimax-3',
          object: 'chat.completion.chunk',
          created: 0,
          model: 'MiniMax-M4',
          choices: [
            {
              index: 0,
              delta: { role: 'assistant', content: '<think>Inline thought.</think>Visible answer.' },
              finish_reason: null,
            },
          ],
        },
        {
          id: 'chatcmpl-minimax-3',
          object: 'chat.completion.chunk',
          created: 0,
          model: 'MiniMax-M4',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        },
      ])
    )

    const result = await model.chat([{ role: 'user', content: 'Solve it.' }], {})

    expect(result.contentParts).toEqual([
      expect.objectContaining({ type: 'reasoning', text: 'Inline thought.' }),
      expect.objectContaining({ type: 'text', text: 'Visible answer.' }),
    ])
  })

  it('normalizes a custom apiHost without /v1', async () => {
    const hostWithoutVersion = defaultHost.replace(/\/v1$/, '')
    const { model, dependencies } = createMiniMaxModel(provider, 'MiniMax-M4', {
      apiHost: hostWithoutVersion,
      stream: false,
    })
    const apiRequest = vi.mocked(dependencies.request.apiRequest)
    apiRequest.mockResolvedValueOnce(
      jsonResponse({
        id: 'chatcmpl-minimax-4',
        object: 'chat.completion',
        created: 0,
        model: 'MiniMax-M4',
        choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
      })
    )

    await model.chat([{ role: 'user', content: 'Ping' }], {})

    expect(apiRequest.mock.calls[0]?.[0]?.url).toBe(`${defaultHost}/chat/completions`)
  })

  it('routes transcription requests to MiniMax /speech_to_text', async () => {
    const { model, dependencies } = createMiniMaxModel(provider, 'asr-1.0')
    const apiRequest = vi.mocked(dependencies.request.apiRequest)
    apiRequest.mockResolvedValueOnce(jsonResponse({ text: 'hello minimax' }))

    const text = await model.transcribe?.(new Uint8Array([1, 2, 3]), {
      mediaType: 'audio/wav',
      language: 'zh',
    })

    expect(text).toBe('hello minimax')
    const request = apiRequest.mock.calls[0]?.[0]
    expect(request?.url).toBe(`${defaultHost}/speech_to_text`)
    expect(request?.headers).toMatchObject({
      Authorization: 'Bearer sk-minimax-test',
      language: 'zh',
    })
  })

  it('sends the OAuth bearer token when OAuth auth mode is active', async () => {
    const { model, dependencies } = createMiniMaxModel(provider, 'MiniMax-M4', {
      stream: false,
      oauthToken: 'oauth-minimax-token',
    })
    const apiRequest = vi.mocked(dependencies.request.apiRequest)
    apiRequest.mockResolvedValueOnce(
      jsonResponse({
        id: 'chatcmpl-minimax-oauth',
        object: 'chat.completion',
        created: 0,
        model: 'MiniMax-M4',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', reasoning_content: 'OAuth thought', content: 'OAuth answer' },
            finish_reason: 'stop',
          },
        ],
      })
    )

    const result = await model.chat([{ role: 'user', content: 'Hi' }], {})

    const request = apiRequest.mock.calls[0]?.[0]
    expect(request?.url).toBe(`${defaultHost}/chat/completions`)
    expect(new Headers(request?.headers).get('authorization')).toBe('Bearer oauth-minimax-token')
    expect(result.contentParts).toEqual([
      expect.objectContaining({ type: 'reasoning', text: 'OAuth thought' }),
      expect.objectContaining({ type: 'text', text: 'OAuth answer' }),
    ])
  })
})
