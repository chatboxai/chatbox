import { describe, expect, it, vi } from 'vitest'
import { ModelProviderEnum } from '../../types'
import type { ModelDependencies } from '../../types/adapters'
import { getProviderDefinition, getSystemProviders } from '../index'
import type { CreateModelConfig } from '../types'
import { INFERENCE_NET_API_HOST, inferenceNetProvider } from './inference-net'
import InferenceNet from './models/inference-net'

function createMockDependencies(): ModelDependencies {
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
      withScope: vi.fn(),
    },
    getRemoteConfig: vi.fn().mockReturnValue({}),
  }
}

describe('Inference.net provider definition', () => {
  it('registers Inference.net with default endpoint and curated models', () => {
    expect(getProviderDefinition(ModelProviderEnum.InferenceNet)).toBe(inferenceNetProvider)
    expect(inferenceNetProvider.id).toBe('inference-net')
    expect(inferenceNetProvider.name).toBe('Inference.net')
    expect(inferenceNetProvider.defaultSettings?.apiHost).toBe(INFERENCE_NET_API_HOST)

    const modelIds = inferenceNetProvider.defaultSettings?.models?.map((m) => m.modelId)
    expect(modelIds).toEqual([
      'deepseek-v4.1-flash-1017',
      'deepseek-v4.1-flash-1017-cyber',
      'moonshotai/kimi-k3.1-pro',
      'glm-5.3',
      'glm-5.3-flash',
      'inference-net/schematron-v2-turbo',
    ])
    expect(getSystemProviders().map((p) => p.id)).toContain('inference-net')
  })

  it('creates an InferenceNet model instance with default and custom apiHost', () => {
    const model = inferenceNetProvider.createModel({
      settings: {
        provider: ModelProviderEnum.InferenceNet,
        modelId: 'deepseek-v4.1-flash-1017',
        temperature: 0.7,
        topP: 0.9,
        maxTokens: 4096,
        stream: true,
      },
      globalSettings: {} as CreateModelConfig['globalSettings'],
      config: { uuid: 'test-uuid' },
      dependencies: createMockDependencies(),
      providerSetting: {
        apiKey: 'inf-test-key',
      },
      model: {
        modelId: 'deepseek-v4.1-flash-1017',
        nickname: 'DeepSeek V4.1 Flash',
        capabilities: ['reasoning', 'tool_use', 'vision'],
      },
      formattedApiHost: '',
      formattedApiPath: '',
      effectiveApiKey: 'inf-test-key',
    } satisfies CreateModelConfig)

    expect(model).toBeInstanceOf(InferenceNet)
    expect((model as InferenceNet).options.apiHost).toBe(INFERENCE_NET_API_HOST)
    expect((model as InferenceNet).options.apiKey).toBe('inf-test-key')

    const customHostModel = inferenceNetProvider.createModel({
      settings: {
        provider: ModelProviderEnum.InferenceNet,
        modelId: 'glm-5.3',
      },
      globalSettings: {} as CreateModelConfig['globalSettings'],
      config: { uuid: 'test-uuid' },
      dependencies: createMockDependencies(),
      providerSetting: {
        apiKey: 'inf-test-key',
        apiHost: 'https://custom.inference.example/v1',
      },
      model: {
        modelId: 'glm-5.3',
      },
      formattedApiHost: 'https://custom.inference.example/v1',
      formattedApiPath: '',
      effectiveApiKey: 'inf-test-key',
    } satisfies CreateModelConfig)

    expect((customHostModel as InferenceNet).options.apiHost).toBe('https://custom.inference.example/v1')
  })

  it('formats display name using nickname when present', () => {
    expect(
      inferenceNetProvider.getDisplayName?.('deepseek-v4.1-flash-1017', {
        models: [{ modelId: 'deepseek-v4.1-flash-1017', nickname: 'DeepSeek V4.1 Flash' }],
      })
    ).toBe('Inference.net (DeepSeek V4.1 Flash)')
    expect(inferenceNetProvider.getDisplayName?.('glm-5.3')).toBe('Inference.net (glm-5.3)')
  })
})
