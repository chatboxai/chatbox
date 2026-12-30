import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import Nodecode from './models/nodecode'

const NODECODE_API_HOST = 'https://api.nodecode.ai/v1'

export const nodecodeProvider = defineProvider({
  id: ModelProviderEnum.Nodecode,
  name: 'Nodecode',
  type: ModelProviderType.OpenAI,
  urls: {
    website: 'https://nodecode.ai/cyber',
    apiKey: 'https://nodecode.ai/account/keys',
    docs: 'https://nodecode.ai/docs/cyber',
  },
  defaultSettings: {
    apiHost: NODECODE_API_HOST,
    models: [
      {
        modelId: 'nodecode-cyber-v1',
        nickname: 'Cyber v1',
        capabilities: ['tool_use', 'vision', 'reasoning'],
        contextWindow: 1_048_576,
      },
    ],
  },
  createModel: (config) => {
    return new Nodecode(
      {
        apiKey: config.effectiveApiKey,
        apiHost: config.formattedApiHost || NODECODE_API_HOST,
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
    return `Nodecode (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
