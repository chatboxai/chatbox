import { describe, expect, it, vi } from 'vitest'
import { newConfigs, settings } from '../defaults'
import { getModelsDevProviderId } from '../model-registry/provider-mapping'
import { MODELS_DEV_SNAPSHOT } from '../model-registry/snapshot.generated'
import { ModelProviderEnum, ModelProviderType } from '../types'
import RapidMLX from './definitions/models/rapid-mlx'
import { getAllProviders, getModel, getProviderDefinition } from './index'

describe('provider control-plane contracts', () => {
  it('preserves the built-in registration and display order', () => {
    expect(getAllProviders().map((provider) => provider.id)).toEqual([
      'chatbox-ai',
      'openai',
      'openai-responses',
      'gemini',
      'claude',
      'deepseek',
      'qwen',
      'qwen-portal',
      'minimax',
      'minimax-cn',
      'moonshot',
      'moonshot-cn',
      'siliconflow',
      'openrouter',
      'ollama',
      'lm-studio',
      'rapid-mlx',
      'azure',
      'groq',
      'xAI',
      'mistral-ai',
      'perplexity',
      'volcengine',
      'chatglm-6b',
      'github-copilot',
      'opencode-go',
      'opencode-zen',
      'bedrock',
      'vercel-ai-gateway',
      'tencent-hunyuan',
      'xiaomi-mimo',
      'longcat',
      'zhipu-glm-coding-plan',
      'fish-audio',
    ])
  })

  it('registers providers with unique ids', () => {
    const ids = getAllProviders().map((provider) => provider.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('keeps models.dev mapping aligned with provider definitions', () => {
    for (const provider of getAllProviders()) {
      if (!provider.modelsDevProviderId) continue
      expect(getModelsDevProviderId(provider.id)).toBe(provider.modelsDevProviderId)
    }
  })

  it('keeps curated model ids backed by provider defaults or registry data', () => {
    for (const provider of getAllProviders()) {
      if (!provider.curatedModelIds?.length) continue

      const supportedModelIds = new Set(
        [
          ...(provider.defaultSettings?.models?.map((model) => model.modelId) || []),
          ...Object.keys(MODELS_DEV_SNAPSHOT[provider.id] || {}),
        ].map((modelId) => modelId.toLowerCase())
      )

      for (const curatedModelId of provider.curatedModelIds) {
        expect(supportedModelIds.has(curatedModelId.toLowerCase())).toBe(true)
      }
    }
  })
})

describe('Rapid-MLX', () => {
  it('registers as a built-in OpenAI provider with the local default host', () => {
    expect(getProviderDefinition('rapid-mlx')).toMatchObject({
      id: 'rapid-mlx',
      name: 'Rapid-MLX',
      type: ModelProviderType.OpenAI,
      defaultSettings: { apiHost: 'http://127.0.0.1:8000' },
    })
  })

  it('normalizes the default host and lists models using the OpenAI-compatible API', async () => {
    const modelId = 'local-model'
    const apiRequest = vi.fn().mockResolvedValue(Response.json({ data: [{ id: modelId, owned_by: 'rapid-mlx' }] }))
    const instance = getModel({ provider: ModelProviderEnum.RapidMLX, modelId }, settings(), newConfigs(), {
      platformType: 'desktop',
      request: { apiRequest, fetchWithOptions: vi.fn() },
      storage: { saveImage: vi.fn(), getImage: vi.fn() },
      sentry: { captureException: vi.fn(), withScope: vi.fn() },
      getRemoteConfig: () => ({}),
    })

    expect(instance).toBeInstanceOf(RapidMLX)
    const model = instance as RapidMLX
    expect(model.options).toMatchObject({ apiHost: 'http://127.0.0.1:8000/v1', apiKey: '' })
    await expect(model.listModels()).resolves.toEqual([{ modelId, type: 'chat' }])
    expect(apiRequest).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'http://127.0.0.1:8000/v1/models', method: 'GET' })
    )
  })
})
