import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import Ablitera from './models/ablitera'

const ABLITERA_API_HOST = 'https://api.ablitera.ai/v1'

export const abliteraProvider = defineProvider({
  id: ModelProviderEnum.Ablitera,
  name: 'Ablitera',
  type: ModelProviderType.OpenAI,
  description: 'OpenAI-compatible API for abliterated (uncensored) models, billed in CZK.',
  urls: {
    website: 'https://ablitera.ai',
    apiKey: 'https://ablitera.ai/konzole',
    docs: 'https://ablitera.ai/dokumentace',
  },
  defaultSettings: {
    apiHost: ABLITERA_API_HOST,
    models: [
      {
        modelId: 'deepseek-v4.1-flash-abliterated-fast',
        nickname: 'DeepSeek V4.1 Flash 1214',
        capabilities: ['vision', 'tool_use'],
        contextWindow: 1_048_576,
        maxOutput: 131_072,
      },
      {
        modelId: 'deepseek-v4.1-flash-abliterated',
        nickname: 'DeepSeek V4.1 Flash 1214 (slow)',
        capabilities: ['vision', 'tool_use'],
        contextWindow: 1_048_576,
        maxOutput: 131_072,
      },
      {
        modelId: 'glm-5.4-abliterated',
        nickname: 'GLM 5.4',
        capabilities: ['vision', 'tool_use'],
        contextWindow: 1_048_576,
        maxOutput: 131_072,
      },
      {
        modelId: 'kimi-k3.1-pro-abliterated',
        nickname: 'Kimi K3.1 Pro',
        capabilities: ['vision', 'tool_use'],
        contextWindow: 1_048_576,
        maxOutput: 131_072,
      },
      {
        modelId: 'qwen4-35b-abliterated',
        nickname: 'Qwen4 35B',
        capabilities: ['vision', 'tool_use'],
        contextWindow: 1_048_576,
        maxOutput: 131_072,
      },
    ],
  },
  createModel: (config) => {
    return new Ablitera(
      {
        apiKey: config.effectiveApiKey,
        apiHost: config.formattedApiHost || ABLITERA_API_HOST,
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
    return `Ablitera (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
