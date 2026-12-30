import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import OpenAI from './models/openai'

export const KIMCHI_API_HOST = 'https://llm.kimchi.dev/openai/v1'

export const kimchiProvider = defineProvider({
  id: ModelProviderEnum.Kimchi,
  name: 'Kimchi',
  type: ModelProviderType.OpenAI,
  modelsDevProviderId: 'kimchi',
  curatedModelIds: [
    'kimi-k3.1-pro',
    'deepseek-v4.1-flash-1017',
    'deepseek-v4-flash-0731',
    'glm-5.3',
    'glm-5.3-flash',
    'minimax-m3.1-flash',
    'muse-spark-open-fp4',
    'ergo-1.0',
    'gemma-4-31b',
  ],
  urls: {
    website: 'https://kimchi.dev/',
    docs: 'https://docs.kimchi.dev/docs/model-apis-pricing',
  },
  defaultSettings: {
    apiHost: KIMCHI_API_HOST,
    models: [
      {
        modelId: 'kimi-k3.1-pro',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 1_048_576,
        maxOutput: 131_072,
      },
      {
        modelId: 'deepseek-v4.1-flash-1017',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 1_000_000,
        maxOutput: 384_000,
      },
      {
        modelId: 'deepseek-v4-flash-0731',
        capabilities: ['tool_use', 'reasoning'],
        contextWindow: 1_000_000,
        maxOutput: 384_000,
      },
      {
        modelId: 'glm-5.3',
        capabilities: ['tool_use', 'reasoning'],
        contextWindow: 1_000_000,
        maxOutput: 131_072,
      },
      {
        modelId: 'glm-5.3-flash',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 1_000_000,
        maxOutput: 131_072,
      },
      {
        modelId: 'minimax-m3.1-flash',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 1_000_000,
        maxOutput: 524_288,
      },
      {
        modelId: 'muse-spark-open-fp4',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 1_048_576,
        maxOutput: 131_072,
      },
      {
        modelId: 'ergo-1.0',
        capabilities: ['tool_use', 'reasoning'],
        contextWindow: 1_048_576,
        maxOutput: 131_072,
      },
      {
        modelId: 'gemma-4-31b',
        capabilities: ['tool_use', 'reasoning', 'vision'],
        contextWindow: 262_144,
        maxOutput: 32_768,
      },
    ],
  },
  createModel: (config) => {
    return new OpenAI(
      {
        apiKey: config.effectiveApiKey,
        apiHost: config.formattedApiHost || KIMCHI_API_HOST,
        model: config.model,
        dalleStyle: 'vivid',
        temperature: config.settings.temperature,
        topP: config.settings.topP,
        maxOutputTokens: config.settings.maxTokens,
        injectDefaultMetadata: config.globalSettings.injectDefaultMetadata,
        useProxy: config.providerSetting.useProxy || false,
        stream: config.settings.stream,
        listModelsFallback: config.providerSetting.models || kimchiProvider.defaultSettings?.models,
      },
      config.dependencies
    )
  },
  getDisplayName: (modelId, providerSettings) => {
    return `Kimchi API (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
