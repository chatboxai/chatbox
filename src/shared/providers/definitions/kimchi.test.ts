import { describe, expect, it } from 'vitest'
import { ModelProviderType } from '../../types'
import { KIMCHI_API_HOST, kimchiProvider } from './kimchi'

const activeNativeModels = [
  {
    modelId: 'kimi-k3.1-pro',
    capabilities: ['tool_use', 'reasoning', 'vision'],
    contextWindow: 1_048_576,
    maxOutput: 131_072,
  },
  {
    modelId: 'deepseek-v4.1-flash-1017',
    capabilities: ['tool_use', 'reasoning', 'vision'],
    contextWindow: 1_000_000,
    maxOutput: 384_000,
  },
  {
    modelId: 'deepseek-v4-flash-0731',
    capabilities: ['tool_use', 'reasoning'],
    contextWindow: 1_000_000,
    maxOutput: 384_000,
  },
  {
    modelId: 'glm-5.3',
    capabilities: ['tool_use', 'reasoning'],
    contextWindow: 1_000_000,
    maxOutput: 131_072,
  },
  {
    modelId: 'glm-5.3-flash',
    capabilities: ['tool_use', 'reasoning', 'vision'],
    contextWindow: 1_000_000,
    maxOutput: 131_072,
  },
  {
    modelId: 'minimax-m3.1-flash',
    capabilities: ['tool_use', 'reasoning', 'vision'],
    contextWindow: 1_000_000,
    maxOutput: 524_288,
  },
  {
    modelId: 'muse-spark-open-fp4',
    capabilities: ['tool_use', 'reasoning', 'vision'],
    contextWindow: 1_048_576,
    maxOutput: 131_072,
  },
  {
    modelId: 'ergo-1.0',
    capabilities: ['tool_use', 'reasoning'],
    contextWindow: 1_048_576,
    maxOutput: 131_072,
  },
  {
    modelId: 'gemma-4-31b',
    capabilities: ['tool_use', 'reasoning', 'vision'],
    contextWindow: 262_144,
    maxOutput: 32_768,
  },
]

describe('kimchiProvider', () => {
  it('registers the native OpenAI-compatible endpoint and models.dev catalog', () => {
    expect(kimchiProvider.id).toBe('kimchi')
    expect(kimchiProvider.name).toBe('Kimchi')
    expect(kimchiProvider.type).toBe(ModelProviderType.OpenAI)
    expect(kimchiProvider.modelsDevProviderId).toBe('kimchi')
    expect(kimchiProvider.defaultSettings?.apiHost).toBe(KIMCHI_API_HOST)
  })

  it('curates only active native models with catalog capabilities and limits', () => {
    expect(kimchiProvider.defaultSettings?.models).toEqual(activeNativeModels)
    expect(kimchiProvider.curatedModelIds).toEqual(activeNativeModels.map((model) => model.modelId))
    expect(kimchiProvider.curatedModelIds).not.toContain('kimi-k3')
    expect(kimchiProvider.curatedModelIds).not.toContain('minimax-m3')
    expect(kimchiProvider.curatedModelIds).not.toContain('deepseek-v4.1-flash')
  })

  it('uses the saved model nickname in message display names', () => {
    expect(
      kimchiProvider.getDisplayName?.('kimi-k3.1-pro', {
        models: [{ modelId: 'kimi-k3.1-pro', nickname: 'Kimi Pro' }],
      })
    ).toBe('Kimchi API (Kimi Pro)')
  })
})
