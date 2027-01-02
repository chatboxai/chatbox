import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import Thauma from './models/thauma'

export const thaumaProvider = defineProvider({
  id: ModelProviderEnum.Thauma,
  name: 'Thauma',
  type: ModelProviderType.OpenAI,
  curatedModelIds: [
    'gpt-6.3-astra',
    'gpt-6.2-sol',
    'gpt-6.1-terra',
    'gpt-6-luna',
    'claude-fable-5-2',
    'claude-opus-5-5',
    'claude-sonnet-5-5',
    'claude-haiku-5-5',
    'gemini-4-neon',
    'gemini-4-carbon',
    'gemini-4-hydrogen',
    'grok-4.7',
    'deepseek-v4-pro',
    'deepseek-v4.1-flash',
    'glm-5.4',
    'glm-5.3-flash',
    'qwen4-max',
    'qwen3.8-flash',
    'kimi-k3.1-pro',
    'MiniMax-M4',
  ],
  urls: {
    website: 'https://aithauma.com/',
  },
  defaultSettings: {
    apiHost: 'https://api.aithauma.com/v1',
    models: [
      {
        modelId: 'gpt-6.3-astra',
        nickname: 'GPT-6.3 Astra',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 1_050_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'gpt-6.2-sol',
        nickname: 'GPT-6.2 Sol',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 1_050_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'gpt-6.1-terra',
        nickname: 'GPT-6.1 Terra',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 1_050_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'gpt-6-luna',
        nickname: 'GPT-6 Luna',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 1_050_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'claude-fable-5-2',
        nickname: 'Claude Fable 5.2',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 1_000_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'claude-opus-5-5',
        nickname: 'Claude Opus 5.5',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 1_000_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'claude-sonnet-5-5',
        nickname: 'Claude Sonnet 5.5',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 1_000_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'claude-haiku-5-5',
        nickname: 'Claude Haiku 5.5',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 1_000_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'gemini-4-neon',
        nickname: 'Gemini 4 Neon',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 1_048_576,
        maxOutput: 65_536,
      },
      {
        modelId: 'gemini-4-carbon',
        nickname: 'Gemini 4 Carbon',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 1_048_576,
        maxOutput: 65_536,
      },
      {
        modelId: 'gemini-4-hydrogen',
        nickname: 'Gemini 4 Hydrogen',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 1_048_576,
        maxOutput: 65_536,
      },
      {
        modelId: 'grok-4.7',
        nickname: 'Grok 4.7',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 500_000,
      },
      {
        modelId: 'deepseek-v4-pro',
        nickname: 'DeepSeek V4 Pro',
        capabilities: ['tool_use', 'reasoning'],
        contextWindow: 384_000,
      },
      {
        modelId: 'deepseek-v4.1-flash',
        nickname: 'DeepSeek V4.1 Flash',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 384_000,
      },
      {
        modelId: 'glm-5.4',
        nickname: 'GLM-5.4',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 1_000_000,
      },
      {
        modelId: 'glm-5.3-flash',
        nickname: 'GLM-5.3 Flash',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 1_000_000,
      },
      {
        modelId: 'qwen4-max',
        nickname: 'Qwen4 Max',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 1_000_000,
      },
      {
        modelId: 'qwen3.8-flash',
        nickname: 'Qwen3.8 Flash',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 1_000_000,
      },
      {
        modelId: 'kimi-k3.1-pro',
        nickname: 'Kimi K3.1 Pro',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 1_000_000,
      },
      {
        modelId: 'MiniMax-M4',
        nickname: 'MiniMax M4',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 1_000_000,
      },
    ],
  },
  createModel: (config) => {
    return new Thauma(
      {
        apiKey: config.effectiveApiKey,
        apiHost: config.formattedApiHost || 'https://api.aithauma.com/v1',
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
    return `Thauma API (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
