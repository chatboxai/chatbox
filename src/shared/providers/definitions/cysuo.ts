import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import Cysuo from './models/cysuo'

const CYSUO_API_HOST = 'https://api.cysuo.com/v1'

export const cysuoProvider = defineProvider({
  id: ModelProviderEnum.Cysuo,
  name: 'Cysuo',
  type: ModelProviderType.OpenAI,
  description: 'Cysuo (词元所) OpenAI-compatible models. Use a Guangzhou API key.',
  modelsDevProviderId: 'cysuo',
  curatedModelIds: ['deepseek-v4.1-flash-1017', 'deepseek-v4.1-flash', 'glm-5.4', 'glm-5.3', 'MiniMax-M4'],
  urls: {
    website: 'https://cysuo.com',
    apiKey: 'https://cysuo.com/docs/userguide/apikey',
    docs: 'https://cysuo.com/docs/api-reference/guide',
  },
  defaultSettings: {
    apiHost: CYSUO_API_HOST,
    models: [
      {
        modelId: 'deepseek-v4.1-flash-1017',
        nickname: 'DeepSeek V4.1 Flash 1017',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 393_216,
      },
      {
        modelId: 'deepseek-v4.1-flash',
        nickname: 'DeepSeek V4.1 Flash',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 393_216,
      },
      {
        modelId: 'glm-5.4',
        nickname: 'GLM-5.4',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 131_072,
      },
      {
        modelId: 'glm-5.3',
        nickname: 'GLM-5.3',
        capabilities: ['reasoning', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 131_072,
      },
      {
        modelId: 'MiniMax-M4',
        nickname: 'MiniMax M4',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_000_000,
      },
    ],
  },
  createModel: (config) =>
    new Cysuo(
      {
        apiKey: config.effectiveApiKey,
        apiHost: config.formattedApiHost || CYSUO_API_HOST,
        model: config.model,
        temperature: config.settings.temperature,
        topP: config.settings.topP,
        maxOutputTokens: config.settings.maxTokens,
        stream: config.settings.stream,
      },
      config.dependencies
    ),
  getDisplayName: (modelId, providerSettings) => {
    const nickname = providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname
    return `Cysuo (${nickname || modelId})`
  },
})
