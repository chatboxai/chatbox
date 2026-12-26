import type { ProviderModelInfo } from '../../types'
import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import ChaseLux, { CHASELUX_API_HOST } from './models/chaselux'

const CHASELUX_MODELS: ProviderModelInfo[] = [
  {
    modelId: 'claude-opus-5',
    nickname: 'Claude Opus 5',
    capabilities: ['vision', 'reasoning', 'tool_use'],
    contextWindow: 1_000_000,
    maxOutput: 128_000,
  },
  {
    modelId: 'claude-sonnet-5-5',
    nickname: 'Claude Sonnet 5.5',
    capabilities: ['vision', 'reasoning', 'tool_use'],
    contextWindow: 1_000_000,
    maxOutput: 128_000,
  },
  {
    modelId: 'claude-fable-5-1',
    nickname: 'Claude Fable 5.1',
    capabilities: ['vision', 'reasoning', 'tool_use'],
    contextWindow: 1_000_000,
    maxOutput: 128_000,
  },
  {
    modelId: 'gpt-6.3-astra',
    nickname: 'GPT-6.3 Astra',
    capabilities: ['vision', 'reasoning', 'tool_use'],
    contextWindow: 1_050_000,
    maxOutput: 128_000,
  },
  {
    modelId: 'gpt-6.1-sol',
    nickname: 'GPT-6.1 Sol',
    capabilities: ['vision', 'reasoning', 'tool_use'],
    contextWindow: 1_050_000,
    maxOutput: 128_000,
  },
  {
    modelId: 'gemini-4-neon',
    nickname: 'Gemini 4 Neon',
    capabilities: ['vision', 'reasoning', 'tool_use'],
    contextWindow: 1_048_576,
    maxOutput: 65_536,
  },
  {
    modelId: 'gemini-3.1-pro',
    nickname: 'Gemini 3.1 Pro',
    capabilities: ['vision', 'reasoning', 'tool_use'],
    contextWindow: 1_048_576,
    maxOutput: 65_536,
  },
  {
    modelId: 'grok-4.7',
    nickname: 'Grok 4.7',
    capabilities: ['vision', 'reasoning', 'tool_use'],
    contextWindow: 500_000,
    maxOutput: 500_000,
  },
  {
    modelId: 'deepseek-v4.1-flash',
    nickname: 'DeepSeek V4.1 Flash',
    capabilities: ['vision', 'reasoning', 'tool_use'],
    contextWindow: 1_000_000,
    maxOutput: 384_000,
  },
  {
    modelId: 'glm-5.3',
    nickname: 'GLM-5.3',
    capabilities: ['reasoning', 'tool_use'],
    contextWindow: 1_000_000,
    maxOutput: 131_072,
  },
  {
    modelId: 'kimi-k3-pro',
    nickname: 'Kimi K3 Pro',
  },
]

export const chaseLuxProvider = defineProvider({
  id: ModelProviderEnum.ChaseLux,
  name: 'ChaseLux',
  type: ModelProviderType.OpenAI,
  modelsDevProviderId: 'chaselux',
  curatedModelIds: CHASELUX_MODELS.map((model) => model.modelId),
  urls: {
    website: 'https://chaselux.com/',
    docs: 'https://chaselux.com/docs/beginner-guide',
    models: 'https://chaselux.com/model-plaza',
  },
  defaultSettings: {
    apiHost: CHASELUX_API_HOST,
    models: CHASELUX_MODELS,
  },
  createModel: (config) => {
    return new ChaseLux(
      {
        apiKey: config.effectiveApiKey,
        apiHost: config.formattedApiHost || CHASELUX_API_HOST,
        model: config.model,
        temperature: config.settings.temperature,
        topP: config.settings.topP,
        maxOutputTokens: config.settings.maxTokens,
        stream: config.settings.stream,
        listModelsFallback: chaseLuxProvider.defaultSettings?.models,
      },
      config.dependencies
    )
  },
  getDisplayName: (modelId, providerSettings) => {
    return `ChaseLux (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
