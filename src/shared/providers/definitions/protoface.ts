import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import Protoface from './models/protoface'

const PROTOFACE_API_HOST = 'https://llm.protoface.com/v1'

export const protofaceProvider = defineProvider({
  id: ModelProviderEnum.Protoface,
  name: 'Protoface',
  type: ModelProviderType.OpenAI,
  urls: {
    website: 'https://protoface.com',
    apiKey: 'https://app.protoface.com/api-keys',
    docs: 'https://docs.protoface.com/guides/llm-inference',
  },
  defaultSettings: {
    apiHost: PROTOFACE_API_HOST,
    models: [
      {
        modelId: 'deepseek/deepseek-v4.1-flash-1214',
        nickname: 'DeepSeek V4.1 Flash',
        capabilities: ['reasoning', 'tool_use', 'vision'],
        contextWindow: 1_048_576,
        maxOutput: 1_048_576,
      },
      {
        modelId: 'moonshotai/kimi-k3.1-pro',
        nickname: 'Kimi K3.1 Pro',
        capabilities: ['reasoning', 'tool_use', 'vision'],
        contextWindow: 1_048_576,
        maxOutput: 131_072,
      },
      {
        modelId: 'z-ai/glm-5.3',
        nickname: 'GLM 5.3',
        capabilities: ['reasoning', 'tool_use'],
        contextWindow: 1_048_576,
        maxOutput: 1_048_576,
      },
      {
        modelId: 'z-ai/glm-5.3-flash',
        nickname: 'GLM 5.3 Flash',
        capabilities: ['reasoning', 'tool_use', 'vision'],
        contextWindow: 1_048_576,
        maxOutput: 196_608,
      },
    ],
  },
  createModel: (config) => {
    return new Protoface(
      {
        apiKey: config.effectiveApiKey,
        apiHost: config.formattedApiHost || PROTOFACE_API_HOST,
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
    return `Protoface (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
