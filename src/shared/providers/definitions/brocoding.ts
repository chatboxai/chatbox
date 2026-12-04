import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import Brocoding from './models/brocoding'

const BROCODING_API_HOST = 'https://brocod.ing/v1'

export const brocodingProvider = defineProvider({
  id: ModelProviderEnum.Brocoding,
  name: 'Brocoding',
  type: ModelProviderType.OpenAI,
  description: 'OpenAI-compatible API gateway for Claude, GPT, Gemini, DeepSeek, Grok and more',
  urls: {
    website: 'https://brocod.ing',
    apiKey: 'https://brocod.ing/keys',
    docs: 'https://brocod.ing/docs',
    models: 'https://brocod.ing/models',
  },
  defaultSettings: {
    apiHost: BROCODING_API_HOST,
    models: [
      {
        modelId: 'claude-sonnet-5.5',
        nickname: 'Claude Sonnet 5.5',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'claude-opus-5.5',
        nickname: 'Claude Opus 5.5',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'claude-haiku-5.5',
        nickname: 'Claude Haiku 5.5',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'gpt-6.2-sol',
        nickname: 'GPT-6.2 Sol',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_050_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'gpt-6.2-astra',
        nickname: 'GPT-6.2 Astra',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_050_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'gemini-4-carbon',
        nickname: 'Gemini 4 Carbon',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 65_536,
      },
      {
        modelId: 'gemini-4-hydrogen',
        nickname: 'Gemini 4 Hydrogen',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 65_536,
      },
      {
        modelId: 'deepseek-v4.1',
        nickname: 'DeepSeek V4.1 Flash',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 384_000,
      },
      {
        modelId: 'grok-4.7',
        nickname: 'Grok 4.7',
        capabilities: ['vision', 'tool_use'],
        contextWindow: 500_000,
        maxOutput: 20_000,
      },
      {
        modelId: 'glm-5.3',
        nickname: 'GLM 5.3',
        capabilities: ['reasoning', 'tool_use'],
        contextWindow: 200_000,
        maxOutput: 131_072,
      },
      {
        modelId: 'kimi-k3.1-pro',
        nickname: 'Kimi K3.1 Pro',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 262_144,
        maxOutput: 32_768,
      },
    ],
  },
  createModel: (config) => {
    return new Brocoding(
      {
        apiKey: config.effectiveApiKey,
        apiHost: config.formattedApiHost || BROCODING_API_HOST,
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
    return `Brocoding (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
