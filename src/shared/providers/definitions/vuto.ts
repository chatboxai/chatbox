import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import Vuto from './models/vuto'

export const VUTO_API_HOST = 'https://vuto.ai/v2'

export const vutoProvider = defineProvider({
  id: ModelProviderEnum.Vuto,
  name: 'Vuto',
  type: ModelProviderType.OpenAI,
  urls: {
    website: 'https://vuto.ai',
    apiKey: 'https://vuto.ai/console/keys',
    docs: 'https://vuto.ai/developers',
  },
  defaultSettings: {
    apiHost: VUTO_API_HOST,
    apiPath: '/chat/completions',
    models: [
      {
        modelId: 'vuto-2',
        nickname: 'Vuto 2',
        capabilities: ['reasoning', 'tool_use', 'vision'],
        contextWindow: 524_288,
        maxOutput: 16_384,
      },
    ],
  },
  createModel: (config) => {
    return new Vuto(
      {
        apiKey: config.effectiveApiKey,
        apiHost: config.formattedApiHost || VUTO_API_HOST,
        model: config.model,
        temperature: config.settings.temperature,
        topP: config.settings.topP,
        maxOutputTokens: config.settings.maxTokens,
        stream: config.settings.stream,
        useProxy: config.providerSetting.useProxy || false,
        listModelsFallback: config.providerSetting.models || vutoProvider.defaultSettings?.models,
      },
      config.dependencies
    )
  },
  getDisplayName: (modelId, providerSettings) => {
    return `Vuto (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
