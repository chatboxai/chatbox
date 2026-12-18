import { createOAuthCredentialManager, createOpenAIOAuthFetch, isUsingOAuth } from '../../oauth'
import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import OpenAIResponses from './models/openai-responses'

export const openaiResponsesProvider = defineProvider({
  id: ModelProviderEnum.OpenAIResponses,
  name: 'OpenAI (Responses)',
  type: ModelProviderType.OpenAIResponses,
  modelsDevProviderId: 'openai',
  curatedModelIds: [
    'gpt-6.3-astra',
    'gpt-6.2-astra',
    'gpt-6.2-sol',
    'gpt-6-astra',
    'gpt-6.1-sol',
    'gpt-6.1-terra',
    'gpt-6-luna',
    'gpt-5.6-sol',
    'gpt-5.6-terra',
    'gpt-5.6-luna',
    'gpt-5.4',
    'gpt-5.4-mini',
    'gpt-5.4-nano',
    'gpt-5.2',
    'gpt-5.2-pro',
  ],
  urls: {
    website: 'https://openai.com',
    docs: 'https://platform.openai.com/docs/api-reference/responses',
  },
  defaultSettings: {
    apiHost: 'https://api.openai.com',
    apiPath: '/responses',
    // Responses API supported models - https://platform.openai.com/docs/api-reference/responses
    models: [
      {
        modelId: 'gpt-6.3-astra',
        capabilities: ['vision', 'tool_use', 'reasoning'],
        contextWindow: 1_050_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'gpt-6.2-astra',
        capabilities: ['vision', 'tool_use', 'reasoning'],
        contextWindow: 1_050_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'gpt-6.2-sol',
        capabilities: ['vision', 'tool_use', 'reasoning'],
        contextWindow: 1_050_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'gpt-6-astra',
        capabilities: ['vision', 'tool_use', 'reasoning'],
        contextWindow: 1_050_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'gpt-6.1-sol',
        capabilities: ['vision', 'tool_use', 'reasoning'],
        contextWindow: 1_050_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'gpt-6.1-terra',
        capabilities: ['vision', 'tool_use', 'reasoning'],
        contextWindow: 1_050_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'gpt-6-luna',
        capabilities: ['vision', 'tool_use', 'reasoning'],
        contextWindow: 1_050_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'gpt-5.6-sol',
        capabilities: ['vision', 'tool_use', 'reasoning'],
        contextWindow: 1_050_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'gpt-5.6-terra',
        capabilities: ['vision', 'tool_use', 'reasoning'],
        contextWindow: 1_050_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'gpt-5.6-luna',
        capabilities: ['vision', 'tool_use', 'reasoning'],
        contextWindow: 1_050_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'gpt-5.4',
        capabilities: ['vision', 'tool_use', 'reasoning'],
        contextWindow: 1_050_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'gpt-5.4-mini',
        capabilities: ['vision', 'tool_use', 'reasoning'],
        contextWindow: 400_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'gpt-5.4-nano',
        capabilities: ['vision', 'tool_use', 'reasoning'],
        contextWindow: 400_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'gpt-5.2',
        capabilities: ['vision', 'tool_use', 'reasoning'],
        contextWindow: 400_000,
        maxOutput: 128_000,
      },
      {
        modelId: 'gpt-5.2-pro',
        capabilities: ['vision', 'tool_use', 'reasoning'],
        contextWindow: 400_000,
        maxOutput: 128_000,
      },
    ],
  },
  createModel: (config) => {
    const isOAuth = isUsingOAuth(config.providerSetting, config.dependencies.platformType || 'desktop')
    const credentialManager = createOAuthCredentialManager(
      ModelProviderEnum.OpenAIResponses,
      config.providerSetting,
      config.dependencies
    )
    return new OpenAIResponses(
      {
        apiKey: isOAuth ? 'oauth-placeholder' : config.effectiveApiKey,
        apiHost: config.formattedApiHost,
        apiPath:
          config.providerSetting.apiPath ||
          config.globalSettings.providers?.[config.settings.provider!]?.apiPath ||
          '/responses',
        model: config.model,
        temperature: config.settings.temperature,
        topP: config.settings.topP,
        maxOutputTokens: config.settings.maxTokens,
        stream: config.settings.stream,
        useProxy: config.providerSetting.useProxy,
        customFetch:
          isOAuth && credentialManager ? createOpenAIOAuthFetch(config.dependencies, credentialManager) : undefined,
        listModelsFallback: isOAuth
          ? config.providerSetting.models || openaiResponsesProvider.defaultSettings?.models
          : undefined,
        skipRemoteModelList: isOAuth,
      },
      config.dependencies
    )
  },
  getDisplayName: (modelId, providerSettings) => {
    return `OpenAI Responses API (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
