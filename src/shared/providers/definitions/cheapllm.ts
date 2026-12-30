import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import CheapLLM from './models/cheapllm'

export const cheapLLMProvider = defineProvider({
  id: ModelProviderEnum.CheapLLM,
  name: 'CheapLLM',
  type: ModelProviderType.OpenAI,
  modelsDevProviderId: 'cheapllm',
  curatedModelIds: [
    'deepseek-v4.1-flash-1017',
    'deepseek-v4.1-flash-1214',
    'deepseek-v4.1-flash-1214-tee',
    'qwen4-35b-a3b',
  ],
  urls: {
    website: 'https://cheapllm.shop',
    apiKey: 'https://cheapllm.shop/dashboard',
    docs: 'https://cheapllm.shop/docs',
    models: 'https://cheapllm.shop/docs#models',
  },
  defaultSettings: {
    apiHost: 'https://cheapllm.shop/v1',
    models: [
      {
        modelId: 'deepseek-v4.1-flash-1017',
        nickname: 'DeepSeek V4.1 Flash 1017',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 262_144,
      },
      {
        modelId: 'deepseek-v4.1-flash-1214',
        nickname: 'DeepSeek V4.1 Flash 1214',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_048_576,
      },
      {
        modelId: 'deepseek-v4.1-flash-1214-tee',
        nickname: 'DeepSeek V4.1 Flash 1214 TEE',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_048_576,
      },
      {
        modelId: 'qwen4-35b-a3b',
        nickname: 'Qwen4 35B A3B',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 500_000,
      },
    ],
  },
  createModel: (config) => {
    return new CheapLLM(
      {
        apiKey: config.effectiveApiKey,
        apiHost: config.formattedApiHost || 'https://cheapllm.shop/v1',
        apiPath: config.formattedApiPath || '/chat/completions',
        model: config.model,
        temperature: config.settings.temperature,
        topP: config.settings.topP,
        maxOutputTokens: config.settings.maxTokens,
        stream: config.settings.stream,
        useProxy: config.providerSetting.useProxy || false,
      },
      config.dependencies
    )
  },
  getDisplayName: (modelId, providerSettings) => {
    return `CheapLLM (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
