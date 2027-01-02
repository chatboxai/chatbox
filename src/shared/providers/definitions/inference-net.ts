import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import InferenceNet from './models/inference-net'

export const INFERENCE_NET_API_HOST = 'https://api.inference.net/v1'

export const inferenceNetProvider = defineProvider({
  id: ModelProviderEnum.InferenceNet,
  name: 'Inference.net',
  type: ModelProviderType.OpenAI,
  urls: {
    website: 'https://inference.net',
    docs: 'https://docs.inference.net',
  },
  defaultSettings: {
    apiHost: INFERENCE_NET_API_HOST,
    models: [
      {
        modelId: 'deepseek-v4.1-flash-1017',
        nickname: 'DeepSeek V4.1 Flash',
        capabilities: ['reasoning', 'tool_use', 'vision'],
        contextWindow: 1_040_000,
        maxOutput: 393_216,
      },
      {
        modelId: 'deepseek-v4.1-flash-1017-cyber',
        nickname: 'DeepSeek V4.1 Flash Cyber',
        capabilities: ['tool_use', 'vision'],
        contextWindow: 1_040_000,
        maxOutput: 393_216,
      },
      {
        modelId: 'moonshotai/kimi-k3.1-pro',
        nickname: 'Kimi K3.1 Pro',
        capabilities: ['reasoning', 'tool_use', 'vision'],
        contextWindow: 1_048_576,
        maxOutput: 1_048_576,
      },
      {
        modelId: 'glm-5.3',
        nickname: 'GLM-5.3',
        capabilities: ['reasoning', 'tool_use'],
        contextWindow: 1_048_576,
        maxOutput: 943_718,
      },
      {
        modelId: 'glm-5.3-flash',
        nickname: 'GLM-5.3 Flash',
        capabilities: ['reasoning', 'tool_use', 'vision'],
        contextWindow: 1_048_576,
        maxOutput: 262_144,
      },
      {
        modelId: 'inference-net/schematron-v2-turbo',
        nickname: 'Schematron V2 Turbo',
        capabilities: [],
        contextWindow: 128_000,
        maxOutput: 8_192,
      },
    ],
  },
  createModel: (config) => {
    return new InferenceNet(
      {
        apiKey: config.effectiveApiKey,
        apiHost: config.formattedApiHost || INFERENCE_NET_API_HOST,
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
    return `Inference.net (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
