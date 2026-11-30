import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import AssetFeed from './models/assetfeed'

export const ASSETFEED_API_HOST = 'https://api.assetfeed.com/api/v1/models'

export const assetFeedProvider = defineProvider({
  id: ModelProviderEnum.AssetFeed,
  name: 'AssetFeed',
  type: ModelProviderType.OpenAI,
  urls: {
    website: 'https://assetfeed.com/models',
    apiKey: 'https://assetfeed.com/api-keys',
    docs: 'https://assetfeed.com/models/embeddings/api',
  },
  defaultSettings: {
    apiHost: ASSETFEED_API_HOST,
    models: [
      { modelId: 'assetfeed/assetfeed-embed-v1', nickname: 'AssetFeed Embed v1', type: 'embedding' },
      { modelId: 'assetfeed/assetfeed-rerank-v1', nickname: 'AssetFeed Rerank v1', type: 'rerank' },
    ],
  },
  createModel: (config) => {
    return new AssetFeed(
      {
        apiKey: config.effectiveApiKey,
        apiHost: config.formattedApiHost || ASSETFEED_API_HOST,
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
    return `AssetFeed (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
