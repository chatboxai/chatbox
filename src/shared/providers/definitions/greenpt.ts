import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import GreenPT from './models/greenpt'

export const greenPTProvider = defineProvider({
  id: ModelProviderEnum.GreenPT,
  name: 'GreenPT',
  type: ModelProviderType.OpenAI,
  description: 'OpenAI-compatible chat and embeddings through the GreenPT EU endpoint.',
  urls: {
    website: 'https://greenpt.com/',
    apiKey: 'https://account.greenpt.ai/api/keys',
    docs: 'https://docs.greenpt.ai/get-started',
    models: 'https://docs.greenpt.ai/model-cards',
  },
  defaultSettings: {
    apiHost: 'https://api.greenpt.ai/v1',
    models: [
      {
        modelId: 'deepseek-v4.1-flash-1214',
        contextWindow: 1_000_000,
        maxOutput: 262_144,
        capabilities: ['vision', 'reasoning', 'tool_use'],
      },
      {
        modelId: 'glm-5.4',
        contextWindow: 1_000_000,
        maxOutput: 128_000,
        capabilities: ['vision', 'reasoning', 'tool_use'],
      },
      {
        modelId: 'green-embedding',
        type: 'embedding',
        contextWindow: 32_000,
      },
    ],
  },
  createModel: (config) => {
    return new GreenPT(
      {
        apiKey: config.effectiveApiKey,
        apiHost: config.formattedApiHost,
        model: config.model,
        temperature: config.settings.temperature,
        topP: config.settings.topP,
        maxOutputTokens: config.settings.maxTokens,
        stream: config.settings.stream,
      },
      config.dependencies
    )
  },
  getDisplayName: (modelId, providerSettings) => {
    return `GreenPT API (${providerSettings?.models?.find((model) => model.modelId === modelId)?.nickname || modelId})`
  },
})
