import { settings as getDefaultSettings, newConfigs } from 'src/shared/defaults'
import { ModelProviderEnum, type SessionSettings, type Settings } from 'src/shared/types'
import type { ModelDependencies } from 'src/shared/types/adapters'
import type { SentryScope } from 'src/shared/utils/sentry_adapter'
import { describe, expect, it, vi } from 'vitest'
import { getModel, getProviderDefinition, getSystemProviders } from '../index'
import { iteraComputeProvider } from './iteracompute'
import IteraCompute from './models/iteracompute'

const mockScope: SentryScope = {
  setTag: vi.fn(),
  setExtra: vi.fn(),
}

const mockDependencies: ModelDependencies = {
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

describe('IteraCompute provider', () => {
  it('registers IteraCompute in built-in providers with verified defaults', () => {
    expect(getProviderDefinition('iteracompute')).toBeDefined()
    expect(getSystemProviders().map((p) => p.id)).toContain('iteracompute')
    expect(iteraComputeProvider.id).toBe(ModelProviderEnum.IteraCompute)
    expect(iteraComputeProvider.defaultSettings?.apiHost).toBe('https://api.iteracompute.com/v1')
    const defaultIds = iteraComputeProvider.defaultSettings?.models?.map((m) => m.modelId) ?? []
    expect(defaultIds).toContain('Auto')
    expect(defaultIds).toContain('deepseek/deepseek-v4.1-flash-1017')
  })

  it('instantiates IteraCompute model and honors custom apiHost overrides', () => {
    const defaultSettings = getDefaultSettings()
    const globalSettings: Settings = {
      ...defaultSettings,
      providers: {
        ...defaultSettings.providers,
        [ModelProviderEnum.IteraCompute]: {
          apiKey: 'ic-test-key',
          apiHost: 'https://proxy.example.com/v1',
          models: [{ modelId: 'Auto' }],
        },
      },
    }
    const sessionSettings: SessionSettings = {
      provider: ModelProviderEnum.IteraCompute,
      modelId: 'Auto',
      stream: true,
    }
    const model = getModel(sessionSettings, globalSettings, newConfigs(), mockDependencies)
    expect(model).toBeInstanceOf(IteraCompute)
    expect((model as IteraCompute).options.apiHost).toBe('https://proxy.example.com/v1')
  })

  it('discovers chat models from /v1/models while filtering non-chat media routes and falling back on 401', async () => {
    const customFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            object: 'list',
            data: [
              {
                id: 'Auto',
                context_window: 1000000,
                max_output_tokens: 128000,
                model_disclosure: {
                  request_contract: {
                    gateway_endpoints: ['/v1/chat/completions', '/v1/responses'],
                  },
                  model_parameters: {
                    features: { tools: true, reasoning: true, vision: true },
                  },
                },
              },
              {
                id: 'kling/kling-3.0-omni',
                context_window: null,
                max_output_tokens: null,
                model_disclosure: {
                  request_contract: {
                    gateway_endpoints: ['/v1/videos', '/v1/videos/{video_id}'],
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
    )

    const model = new IteraCompute(
      {
        apiKey: 'ic-test-key',
        model: { modelId: 'Auto' },
        customFetch: customFetch as unknown as typeof globalThis.fetch,
        listModelsFallback: [{ modelId: 'Auto' }],
      },
      mockDependencies
    )

    const discovered = await model.listModels()
    expect(discovered).toEqual([
      {
        modelId: 'Auto',
        type: 'chat',
        contextWindow: 1000000,
        maxOutput: 128000,
        capabilities: ['vision', 'reasoning', 'tool_use'],
      },
    ])

    const failingFetch = vi.fn(
      async () => new Response(JSON.stringify({ error: { message: 'Unauthorized' } }), { status: 401 })
    )
    const fallbackModel = new IteraCompute(
      {
        apiKey: 'bad-key',
        model: { modelId: 'Auto' },
        customFetch: failingFetch as unknown as typeof globalThis.fetch,
        listModelsFallback: [{ modelId: 'Auto' }],
      },
      mockDependencies
    )
    expect(await fallbackModel.listModels()).toEqual([{ modelId: 'Auto' }])
  })
})
