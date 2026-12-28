import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import Orvado from './models/orvado'

const ORVADO_API_HOST = 'https://orvado.dev/v1'

export const orvadoProvider = defineProvider({
  id: ModelProviderEnum.Orvado,
  name: 'Orvado',
  type: ModelProviderType.OpenAI,
  urls: {
    website: 'https://orvado.dev',
    apiKey: 'https://orvado.dev',
    docs: 'https://orvado.dev/v1/pricing',
  },
  defaultSettings: {
    apiHost: ORVADO_API_HOST,
    models: [
      {
        modelId: 'gpt-6-astra',
        nickname: 'GPT-6 Astra',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_050_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'gpt-6.1-sol',
        nickname: 'GPT-6.1 Sol',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 272_000,
        maxOutput: 32_768,
      },
      {
        modelId: 'gpt-6.3-astra',
        nickname: 'GPT-6.3 Astra',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_050_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'claude-opus-5-5',
        nickname: 'Claude Opus 5.5',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 64_000,
      },
      {
        modelId: 'claude-sonnet-5-5',
        nickname: 'Claude Sonnet 5.5',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 64_000,
      },
      {
        modelId: 'gemini-4-hydrogen',
        nickname: 'Gemini 4 Hydrogen',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_048_576,
        maxOutput: 65_536,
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
    ],
  },
  createModel: (config) => {
    return new Orvado(
      {
        apiKey: config.effectiveApiKey,
        apiHost: config.formattedApiHost || ORVADO_API_HOST,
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
    return `Orvado (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
