import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import SpicyAPI from './models/spicyapi'

const SPICYAPI_API_HOST = 'https://api.spicyapi.ai/v1'

export const spicyapiProvider = defineProvider({
  id: ModelProviderEnum.SpicyAPI,
  name: 'SpicyAPI',
  type: ModelProviderType.OpenAI,
  urls: {
    website: 'https://spicyapi.ai',
    apiKey: 'https://spicyapi.ai/console/keys',
    docs: 'https://docs.spicyapi.ai/docs/migrate-from-openai',
  },
  defaultSettings: {
    apiHost: SPICYAPI_API_HOST,
    models: [
      {
        modelId: 'deepseek/v4.1-flash/chat',
        nickname: 'DeepSeek V4.1 Flash',
        capabilities: ['tool_use'],
      },
      {
        modelId: 'deepseek/v4-pro/chat',
        nickname: 'DeepSeek V4 Pro',
        capabilities: ['reasoning', 'tool_use'],
      },
      {
        modelId: 'openai/gpt-5.4/chat',
        nickname: 'GPT-5.4',
        capabilities: ['vision', 'reasoning', 'tool_use'],
      },
      {
        modelId: 'openai/gpt-5.4-mini/chat',
        nickname: 'GPT-5.4 Mini',
        capabilities: ['vision', 'tool_use'],
      },
      {
        modelId: 'anthropic/claude-sonnet-5.6/chat',
        nickname: 'Claude Sonnet 5.6',
        capabilities: ['vision', 'reasoning', 'tool_use'],
      },
      {
        modelId: 'anthropic/claude-opus-5.6/chat',
        nickname: 'Claude Opus 5.6',
        capabilities: ['vision', 'reasoning', 'tool_use'],
      },
      {
        modelId: 'google/gemini-3.8-flash/chat',
        nickname: 'Gemini 3.8 Flash',
        capabilities: ['vision', 'reasoning', 'tool_use'],
      },
      {
        modelId: 'zai/glm-5.4/chat',
        nickname: 'GLM-5.4',
        capabilities: ['reasoning', 'tool_use'],
      },
    ],
  },
  createModel: (config) => {
    return new SpicyAPI(
      {
        apiKey: config.effectiveApiKey,
        apiHost: config.formattedApiHost || SPICYAPI_API_HOST,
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
    return `SpicyAPI (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
