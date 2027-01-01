import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import SuperToken from './models/supertoken'

const SUPERTOKEN_API_HOST = 'https://api.supertoken.id/v1'

export const superTokenProvider = defineProvider({
  id: ModelProviderEnum.SuperToken,
  name: 'SUPERTOKEN',
  type: ModelProviderType.OpenAI,
  description: 'Prepaid AI API credits with one OpenAI-compatible key',
  urls: {
    website: 'https://supertoken.id',
    apiKey: 'https://supertoken.id',
    docs: 'https://supertoken.id',
  },
  defaultSettings: {
    apiHost: SUPERTOKEN_API_HOST,
    models: [{ modelId: 'supertoken/glm-5.3-flash', nickname: 'GLM-5.3 Flash' }],
  },
  createModel: (config) => {
    return new SuperToken(
      {
        apiKey: config.effectiveApiKey,
        apiHost: config.formattedApiHost || SUPERTOKEN_API_HOST,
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
    return `SUPERTOKEN (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
