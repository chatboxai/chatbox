import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import Api429 from './models/api429'

const API429_API_HOST = 'https://gateway.api429.com/v1'

export const api429Provider = defineProvider({
  id: ModelProviderEnum.Api429,
  name: 'API429',
  type: ModelProviderType.OpenAI,
  urls: {
    website: 'https://api429.com',
    apiKey: 'https://client.api429.com',
    docs: 'https://api429.com/en/docs',
  },
  defaultSettings: {
    apiHost: API429_API_HOST,
    models: [
      {
        modelId: 'claude-sonnet-5-6',
        nickname: 'Claude Sonnet 5.6',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 64_000,
      },
      {
        modelId: 'claude-opus-5-6',
        nickname: 'Claude Opus 5.6',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 64_000,
      },
      {
        modelId: 'gpt-6.3-astra',
        nickname: 'GPT-6.3 Astra',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_050_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'gpt-6.2-sol',
        nickname: 'GPT-6.2 Sol',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 272_000,
        maxOutput: 32_768,
      },
      {
        modelId: 'gemini-4-neon',
        nickname: 'Gemini 4 Neon',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_048_576,
        maxOutput: 65_536,
      },
      {
        modelId: 'gemini-3.8-flash',
        nickname: 'Gemini 3.8 Flash',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_048_576,
        maxOutput: 65_536,
      },
      {
        modelId: 'deepseek-v4-pro',
        nickname: 'DeepSeek V4 Pro',
        capabilities: ['reasoning', 'tool_use'],
        contextWindow: 163_840,
        maxOutput: 32_768,
      },
      {
        modelId: 'deepseek-v4.1-flash',
        nickname: 'DeepSeek V4.1 Flash',
        capabilities: ['tool_use'],
        contextWindow: 163_840,
        maxOutput: 32_768,
      },
      {
        modelId: 'grok-4.7',
        nickname: 'Grok 4.7',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 256_000,
        maxOutput: 65_536,
      },
    ],
  },
  createModel: (config) => {
    return new Api429(
      {
        apiKey: config.effectiveApiKey,
        apiHost: config.formattedApiHost || API429_API_HOST,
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
    return `API429 (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
