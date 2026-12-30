import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import RapidMLX from './models/rapid-mlx'

export const rapidMLXProvider = defineProvider({
  id: ModelProviderEnum.RapidMLX,
  name: 'Rapid-MLX',
  type: ModelProviderType.OpenAI,
  urls: {
    website: 'https://github.com/raullenchai/Rapid-MLX',
  },
  defaultSettings: {
    apiHost: 'http://127.0.0.1:8000',
  },
  createModel: (config) => {
    return new RapidMLX(
      {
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
    return `Rapid-MLX API (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
