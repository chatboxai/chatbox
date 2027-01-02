import { describe, expect, it, vi } from 'vitest'
import { settings as getDefaultSettings, newConfigs } from '../../defaults'
import { getModel } from '../../providers'
import type { SessionSettings, Settings } from '../../types'
import { ModelProviderEnum } from '../../types'
import type { ModelDependencies } from '../../types/adapters'
import type { SentryScope } from '../../utils/sentry_adapter'
import { MOONSHOT_AI_API_HOST, MOONSHOT_CN_API_HOST } from './moonshot'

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
  }
}

function createMoonshotModel(
  provider: ModelProviderEnum.Moonshot | ModelProviderEnum.MoonshotCN,
  modelId: string,
  options: {
    apiHost?: string
    stream?: boolean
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
      [provider]: {
        apiKey: 'sk-moonshot-test',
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
  [ModelProviderEnum.Moonshot, MOONSHOT_AI_API_HOST],
  [ModelProviderEnum.MoonshotCN, MOONSHOT_CN_API_HOST],
] as const)('%s reasoning and endpoint behavior', (provider, defaultHost) => {
  it('preserves streamed reasoning_content alongside the final answer', async () => {
    const { model, dependencies } = createMoonshotModel(provider, 'kimi-k3.1-pro', { stream: true })
    const apiRequest = vi.mocked(dependencies.request.apiRequest)
    apiRequest.mockResolvedValueOnce(
      sseResponse([
        {
          id: 'chatcmpl-kimi-1',
          object: 'chat.completion.chunk',
          created: 0,
          model: 'kimi-k3.1-pro',
          choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: 'Analyzing ' }, finish_reason: null }],
        },
        {
          id: 'chatcmpl-kimi-1',
          object: 'chat.completion.chunk',
          created: 0,
          model: 'kimi-k3.1-pro',
          choices: [{ index: 0, delta: { reasoning_content: 'the problem.' }, finish_reason: null }],
        },
        {
          id: 'chatcmpl-kimi-1',
          object: 'chat.completion.chunk',
          created: 0,
          model: 'kimi-k3.1-pro',
          choices: [{ index: 0, delta: { content: '42' }, finish_reason: null }],
        },
        {
          id: 'chatcmpl-kimi-1',
          object: 'chat.completion.chunk',
          created: 0,
          model: 'kimi-k3.1-pro',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 },
        },
      ])
    )

    const result = await model.chat([{ role: 'user', content: 'Answer?' }], {})

    const request = apiRequest.mock.calls[0]?.[0]
    expect(request?.url).toBe(`${defaultHost}/chat/completions`)
    const body = JSON.parse(String(request?.body))
    expect(body.stream_options).toEqual({ include_usage: true })
    expect(body.temperature).toBeUndefined()
    expect(body.top_p).toBeUndefined()
    expect(result.contentParts).toEqual([
      expect.objectContaining({ type: 'reasoning', text: 'Analyzing the problem.' }),
      expect.objectContaining({ type: 'text', text: '42' }),
    ])
  })

  it('preserves non-streaming reasoning_content before the final answer', async () => {
    const { model, dependencies } = createMoonshotModel(provider, 'kimi-k3.1-pro', { stream: false })
    const apiRequest = vi.mocked(dependencies.request.apiRequest)
    apiRequest.mockResolvedValueOnce(
      jsonResponse({
        id: 'chatcmpl-kimi-2',
        object: 'chat.completion',
        created: 0,
        model: 'kimi-k3.1-pro',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              reasoning_content: 'Let me check.',
              content: 'Confirmed.',
            },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 },
      })
    )

    const result = await model.chat([{ role: 'user', content: 'Verify?' }], {})

    expect(result.contentParts).toEqual([
      expect.objectContaining({ type: 'reasoning', text: 'Let me check.' }),
      expect.objectContaining({ type: 'text', text: 'Confirmed.' }),
    ])
  })

  it('normalizes a custom apiHost without /v1 and keeps sampling params for non-pinned models', async () => {
    const hostWithoutVersion = `${defaultHost.replace(/\/v1$/, '')}/`
    const { model, dependencies } = createMoonshotModel(provider, 'moonshot-v1-8k', {
      apiHost: hostWithoutVersion,
      stream: false,
    })
    const apiRequest = vi.mocked(dependencies.request.apiRequest)
    apiRequest.mockResolvedValueOnce(
      jsonResponse({
        id: 'chatcmpl-kimi-3',
        object: 'chat.completion',
        created: 0,
        model: 'moonshot-v1-8k',
        choices: [{ index: 0, message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }],
      })
    )

    await model.chat([{ role: 'user', content: 'Hi' }], {})

    const request = apiRequest.mock.calls[0]?.[0]
    expect(request?.url).toBe(`${defaultHost}/chat/completions`)
    const body = JSON.parse(String(request?.body))
    expect(body.temperature).toBe(0.7)
    expect(body.top_p).toBe(0.9)
  })
})
