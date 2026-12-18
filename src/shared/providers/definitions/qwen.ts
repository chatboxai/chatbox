import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import Qwen from './models/qwen'

const QWEN_API_HOST = 'https://dashscope.aliyuncs.com/compatible-mode/v1'

export const qwenProvider = defineProvider({
  id: ModelProviderEnum.Qwen,
  name: 'Qwen',
  type: ModelProviderType.OpenAI,
  modelsDevProviderId: 'alibaba',
  curatedModelIds: [
    'qwen4-max',
    'qwen3.8-max',
    'qwen3.8-flash',
    'qwen3.7-max',
    'qwen3.7-plus',
    'qwen3.6-plus',
    'qwen3.6-flash',
    'qwen3-coder-plus',
    'qwen3-vl-plus',
    'qwen3-rerank',
    'qwen3.7-text-rerank',
    'text-embedding-v4',
  ],
  urls: {
    website: 'https://chat.qwen.ai',
    docs: 'https://qwenlm.github.io/qwen-code-docs/en/users/overview/',
  },
  defaultSettings: {
    apiHost: QWEN_API_HOST,
    models: [
      {
        modelId: 'qwen4-max',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 131_072,
      },
      {
        modelId: 'qwen3.8-max',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 131_072,
      },
      {
        modelId: 'qwen3.8-flash',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 131_072,
      },
      {
        modelId: 'qwen3.7-max',
        capabilities: ['reasoning', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 131_072,
      },
      {
        modelId: 'qwen3.7-plus',
        capabilities: ['vision', 'reasoning', 'tool_use'],
        contextWindow: 1_000_000,
        maxOutput: 131_072,
      },
      {
        modelId: 'qwen3.6-plus',
        capabilities: ['tool_use'],
      },
      {
        modelId: 'qwen3.6-flash',
        capabilities: ['tool_use'],
      },
      {
        modelId: 'qwen3-coder-plus',
        capabilities: ['tool_use'],
      },
      {
        modelId: 'qwen3-vl-plus',
        capabilities: ['vision', 'tool_use'],
      },
      {
        modelId: 'qwen3-rerank',
        type: 'rerank',
      },
      {
        modelId: 'qwen3.7-text-rerank',
        type: 'rerank',
      },
      {
        modelId: 'qwen3-vl-rerank',
        type: 'rerank',
      },
      {
        modelId: 'text-embedding-v4',
        type: 'embedding',
      },
      {
        modelId: 'qwen3.7-text-embedding',
        type: 'embedding',
      },
    ],
  },
  createModel: (config) => {
    return new Qwen(
      {
        name: 'Qwen',
        apiKey: config.effectiveApiKey,
        apiHost: config.formattedApiHost || QWEN_API_HOST,
        model: config.model,
        temperature: config.settings.temperature,
        topP: config.settings.topP,
        maxOutputTokens: config.settings.maxTokens,
        useProxy: config.providerSetting.useProxy || false,
        stream: config.settings.stream,
        listModelsFallback: config.providerSetting.models || qwenProvider.defaultSettings?.models,
      },
      config.dependencies
    )
  },
  getDisplayName: (modelId, providerSettings) => {
    return `Qwen (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
