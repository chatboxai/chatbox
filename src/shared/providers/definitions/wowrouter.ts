import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import WowRouter from './models/wowrouter'

const WOWROUTER_API_HOST = 'https://api.wowrouter.org/v1'

export const wowRouterProvider = defineProvider({
  id: ModelProviderEnum.WowRouter,
  name: 'WowRouter',
  type: ModelProviderType.OpenAI,
  urls: {
    website: 'https://wowrouter.org',
    apiKey: 'https://wowrouter.org',
    docs: 'https://wowrouter.org/docs',
  },
  defaultSettings: {
    apiHost: WOWROUTER_API_HOST,
    models: [
      {
        modelId: 'deepseek/deepseek-v4.1-flash-free',
        nickname: 'DeepSeek V4.1 Flash (free)',
        capabilities: ['tool_use'],
        contextWindow: 1_048_576,
      },
      {
        modelId: 'moonshotai/kimi-k3.1-pro:free',
        nickname: 'Kimi K3.1 Pro (free)',
        capabilities: ['tool_use'],
        contextWindow: 1_048_576,
      },
      {
        modelId: 'mistralai/mistral-large-4-0:free',
        nickname: 'Mistral Large 4 (free)',
        capabilities: ['tool_use'],
        contextWindow: 1_048_576,
      },
      {
        modelId: 'nvidia/nemotron-3-ultra-550b-a55b:free',
        nickname: 'Nemotron 3 Ultra (free)',
        capabilities: ['tool_use'],
        contextWindow: 1_000_000,
      },
      {
        modelId: 'anthropic/claude-sonnet-5.5',
        nickname: 'Claude Sonnet 5.5',
        capabilities: ['tool_use'],
        contextWindow: 1_000_000,
      },
      {
        modelId: 'anthropic/claude-opus-5.5',
        nickname: 'Claude Opus 5.5',
        capabilities: ['tool_use'],
        contextWindow: 1_000_000,
      },
      {
        modelId: 'google/gemini-4-carbon',
        nickname: 'Gemini 4 Carbon',
        capabilities: ['tool_use'],
        contextWindow: 1_048_576,
      },
      {
        modelId: 'z-ai/glm-5.4',
        nickname: 'GLM 5.4',
        capabilities: ['tool_use'],
        contextWindow: 1_048_576,
      },
      {
        modelId: 'x-ai/grok-4.7',
        nickname: 'Grok 4.7',
        capabilities: ['tool_use'],
        contextWindow: 500_000,
      },
      {
        modelId: 'moonshotai/kimi-k3.1-pro',
        nickname: 'Kimi K3.1 Pro',
        capabilities: ['tool_use'],
        contextWindow: 1_048_576,
      },
      {
        modelId: 'deepseek/deepseek-v4-pro-0813',
        nickname: 'DeepSeek V4 Pro 0813',
        capabilities: ['tool_use'],
        contextWindow: 1_048_576,
      },
      {
        modelId: 'minimax/minimax-m4',
        nickname: 'MiniMax M4',
        capabilities: ['tool_use'],
        contextWindow: 1_000_000,
      },
    ],
  },
  createModel: (config) => {
    return new WowRouter(
      {
        apiKey: config.effectiveApiKey,
        apiHost: config.formattedApiHost || WOWROUTER_API_HOST,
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
    return `WowRouter API (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
