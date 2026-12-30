import { describe, expect, it } from 'vitest'
import { ModelProviderEnum, ModelProviderType } from '../../types'
import { greenPTProvider } from './greenpt'

describe('GreenPT provider', () => {
  it('registers the OpenAI-compatible endpoint and default models', () => {
    expect(greenPTProvider).toMatchObject({
      id: ModelProviderEnum.GreenPT,
      type: ModelProviderType.OpenAI,
      defaultSettings: {
        apiHost: 'https://api.greenpt.ai/v1',
      },
    })
    expect(greenPTProvider.defaultSettings?.models).toMatchObject([
      { modelId: 'deepseek-v4.1-flash-1214', contextWindow: 1_000_000, maxOutput: 262_144 },
      { modelId: 'glm-5.4', contextWindow: 1_000_000, maxOutput: 128_000 },
      { modelId: 'green-embedding', type: 'embedding', contextWindow: 32_000 },
    ])
  })
})
