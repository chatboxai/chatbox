import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import TopxAI from './models/topxai'

const TOPXAI_API_HOST = 'https://api.topxai.xyz/v1'

// Context windows and output limits are those of
// https://api.topxai.xyz/api/pricing (topx- models, 2026-12-27).
export const topxAIProvider = defineProvider({
  id: ModelProviderEnum.TopxAI,
  name: 'TopxAI',
  type: ModelProviderType.OpenAI,
  urls: {
    website: 'https://api.topxai.xyz',
    apiKey: 'https://api.topxai.xyz/keys',
    docs: 'https://api.topxai.xyz/docs',
    models: 'https://api.topxai.xyz/pricing',
  },
  defaultSettings: {
    apiHost: TOPXAI_API_HOST,
    models: [
      {
        modelId: 'topx-arc',
        nickname: 'TopxAI Arc',
        capabilities: ['vision', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'topx-orb',
        nickname: 'TopxAI Orb',
        capabilities: ['vision', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'topx-cub',
        nickname: 'TopxAI Cub',
        capabilities: ['vision', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'topx-pip',
        nickname: 'TopxAI Pip',
        capabilities: ['vision', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 128_000,
      },
    ],
  },
  createModel: (config) => {
    return new TopxAI(
      {
        apiKey: config.effectiveApiKey,
        apiHost: config.formattedApiHost || TOPXAI_API_HOST,
        model: config.model,
        temperature: config.settings.temperature,
        topP: config.settings.topP,
        maxOutputTokens: config.settings.maxTokens,
        stream: config.settings.stream,
        useProxy: config.providerSetting.useProxy,
      },
      config.dependencies
    )
  },
  getDisplayName: (modelId, providerSettings) => {
    return `TopxAI (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
