import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import SinoGate from './models/sinogate'

const SINOGATE_API_HOST = 'https://api.sinogate.ai/v1'

export const sinoGateProvider = defineProvider({
  id: ModelProviderEnum.SinoGate,
  name: 'SinoGate',
  type: ModelProviderType.OpenAI,
  urls: {
    website: 'https://sinogate.ai',
    apiKey: 'https://sinogate.ai/app/keys',
    docs: 'https://sinogate.ai/docs/use-cases/chatbox',
  },
  defaultSettings: {
    apiHost: SINOGATE_API_HOST,
    models: [
      {
        modelId: 'deepseek-v4-1-flash-261017',
        nickname: 'DeepSeek-V4.1-Flash',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 384_000,
      },
      {
        modelId: 'deepseek-v4-pro-ga-260813',
        nickname: 'DeepSeek-V4-Pro',
        capabilities: ['reasoning', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 384_000,
      },
      {
        modelId: 'qwen4-max',
        nickname: 'Qwen4-Max',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 131_072,
      },
      {
        modelId: 'qwen3.8-max',
        nickname: 'Qwen3.8-Max',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 262_144,
        maxOutput: 65_536,
      },
      {
        modelId: 'qwen3.6-flash',
        nickname: 'Qwen3.6-Flash',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 65_536,
      },
      {
        modelId: 'glm-5.4',
        nickname: 'GLM-5.4',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 200_000,
        maxOutput: 65_536,
      },
      {
        modelId: 'glm-5.3',
        nickname: 'GLM-5.3',
        capabilities: ['reasoning', 'tool_use'],
        contextWindow: 1_048_576,
        maxOutput: 131_072,
      },
      {
        modelId: 'kimi-k3.1-pro',
        nickname: 'Kimi-K3.1-Pro',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 262_144,
        maxOutput: 65_536,
      },
      {
        modelId: 'MiniMax-M3',
        nickname: 'MiniMax-M3',
        capabilities: ['reasoning', 'tool_use'],
        contextWindow: 204_800,
        maxOutput: 65_536,
      },
    ],
  },
  createModel: (config) => {
    return new SinoGate(
      {
        apiKey: config.effectiveApiKey,
        apiHost: config.formattedApiHost || SINOGATE_API_HOST,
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
    return `SinoGate (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
