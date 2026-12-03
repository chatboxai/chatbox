import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import SebAI from './models/sebai'

export const sebAIProvider = defineProvider({
  id: ModelProviderEnum.SebAI,
  name: 'Seb AI',
  type: ModelProviderType.OpenAI,
  urls: {
    website: 'https://sebaioffical.lovable.app/',
  },
  defaultSettings: {
    apiHost: 'https://sebaioffical.lovable.app/api/sebaiapi',
    models: [
      { modelId: 'seb-ai-s1' },
      { modelId: 'seb-ai-s1-pro' },
      { modelId: 'seb-ai-s2' },
      { modelId: 'seb-ai-coder' },
      { modelId: 'seb-ai-s3' },
      { modelId: 'seb-ai-s4' },
      { modelId: 'seb-ai-s4-1' },
    ],
  },
  createModel: (config) => {
    return new SebAI(
      {
        apiKey: config.effectiveApiKey,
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
    return `Seb AI (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
