import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import IteraCompute, { ITERACOMPUTE_API_HOST } from './models/iteracompute'

export const iteraComputeProvider = defineProvider({
  id: ModelProviderEnum.IteraCompute,
  name: 'IteraCompute',
  type: ModelProviderType.OpenAI,
  curatedModelIds: [
    'Auto',
    'anthropic/claude-opus-5-5',
    'anthropic/claude-sonnet-5-5',
    'openai/gpt-6.2-astra',
    'openai/gpt-6.2-sol',
    'gemini/gemini-4-argon',
    'deepseek/deepseek-v4.1-flash-1017',
    'qwen/qwen4-max',
    'moonshotai/kimi-k3.1-pro',
    'z-ai/glm-5.3',
    'minimax/minimax-m3',
  ],
  urls: {
    website: 'https://iteracompute.com/',
    apiKey: 'https://iteracompute.com/dashboard',
    docs: 'https://iteracompute.com/docs/',
    models: 'https://iteracompute.com/models/',
  },
  defaultSettings: {
    apiHost: ITERACOMPUTE_API_HOST,
    models: [
      {
        modelId: 'Auto',
        nickname: 'IteraCompute Auto',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1000000,
        maxOutput: 128000,
      },
      {
        modelId: 'z-ai/glm-5.3',
        capabilities: ['reasoning', 'tool_use'],
        contextWindow: 1048576,
        maxOutput: 131072,
      },
      {
        modelId: 'moonshotai/kimi-k2.5',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 262144,
        maxOutput: 16384,
      },
      {
        modelId: 'moonshotai/kimi-k2.6',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 262144,
        maxOutput: 16384,
      },
      {
        modelId: 'minimax/minimax-m3',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1048576,
        maxOutput: 524288,
      },
      {
        modelId: 'moonshotai/kimi-k2.7-code',
        capabilities: ['reasoning', 'tool_use'],
        contextWindow: 262144,
        maxOutput: 262144,
      },
      {
        modelId: 'z-ai/glm-5.3-flash',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1048576,
        maxOutput: 131072,
      },
      {
        modelId: 'moonshotai/kimi-k3',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1048576,
        maxOutput: 1048576,
      },
      {
        modelId: 'deepseek/deepseek-v4.1-flash',
        capabilities: ['reasoning', 'tool_use'],
        contextWindow: 1048576,
        maxOutput: 390000,
      },
      {
        modelId: 'qwen/qwen3.8-flash',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1048576,
        maxOutput: 131072,
      },
      {
        modelId: 'qwen/qwen3.8-max',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1048576,
        maxOutput: 131072,
      },
      {
        modelId: 'moonshotai/kimi-k3.1-pro',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 917504,
        maxOutput: 131072,
      },
      {
        modelId: 'openai/gpt-6.1-terra',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 922000,
        maxOutput: 128000,
      },
      {
        modelId: 'openai/gpt-6-luna',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1050000,
        maxOutput: 128000,
      },
      {
        modelId: 'gemini/gemini-3.8-flash',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1048576,
        maxOutput: 65536,
      },
      {
        modelId: 'anthropic/claude-fable-5-2',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1000000,
        maxOutput: 128000,
      },
      {
        modelId: 'anthropic/claude-sonnet-5-5',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1000000,
        maxOutput: 128000,
      },
      {
        modelId: 'gemini/gemini-4-argon',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1048576,
        maxOutput: 65536,
      },
      {
        modelId: 'deepseek/deepseek-v4.1-flash-1017',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1048576,
        maxOutput: 390000,
      },
      {
        modelId: 'anthropic/claude-opus-5-5',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1000000,
        maxOutput: 128000,
      },
      {
        modelId: 'openai/gpt-6.1-sol',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1050000,
        maxOutput: 128000,
      },
      {
        modelId: 'openai/gpt-6-astra',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1050000,
        maxOutput: 128000,
      },
      {
        modelId: 'anthropic/claude-haiku-5-5',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1000000,
        maxOutput: 128000,
      },
      {
        modelId: 'deepseek/deepseek-v4-pro-0813',
        capabilities: ['reasoning', 'tool_use'],
        contextWindow: 1048576,
        maxOutput: 390000,
      },
      {
        modelId: 'qwen/qwen4-max',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 983616,
        maxOutput: 262144,
      },
      {
        modelId: 'anthropic/claude-fable-5-1',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1000000,
        maxOutput: 128000,
      },
      {
        modelId: 'openai/gpt-6.2-astra',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 922000,
        maxOutput: 128000,
      },
      {
        modelId: 'openai/gpt-6.2-sol',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 922000,
        maxOutput: 128000,
      },
      {
        modelId: 'gemini/gemini-4-hydrogen',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1048576,
        maxOutput: 65536,
      },
      {
        modelId: 'qwen/qwen3.7-plus',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1000000,
        maxOutput: 131072,
      },
    ],
  },
  createModel: (config) => {
    return new IteraCompute(
      {
        apiKey: config.effectiveApiKey,
        apiHost: config.formattedApiHost || ITERACOMPUTE_API_HOST,
        model: config.model,
        temperature: config.settings.temperature,
        topP: config.settings.topP,
        maxOutputTokens: config.settings.maxTokens,
        stream: config.settings.stream,
        listModelsFallback: iteraComputeProvider.defaultSettings?.models,
      },
      config.dependencies
    )
  },
  getDisplayName: (modelId, providerSettings) => {
    return `IteraCompute (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
