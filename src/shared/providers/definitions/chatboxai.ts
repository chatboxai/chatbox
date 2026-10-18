import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import ChatboxAI from './models/chatboxai'

export const chatboxAIProvider = defineProvider({
  id: ModelProviderEnum.ChatboxAI,
  name: 'Chatbox AI',
  type: ModelProviderType.ChatboxAI,
  urls: {
    website: 'https://chatboxai.app',
    docs: 'https://chatboxai.app/help-center',
  },
  // Chatbox AI chat models accept tools unless the server reports their capabilities.
  modelCapabilities: {
    resolve: (model, capabilities) =>
      model.capabilities === undefined && (!model.type || model.type === 'chat') && !capabilities.includes('tool_use')
        ? [...capabilities, 'tool_use']
        : capabilities,
  },
  createModel: (config) => {
    return new ChatboxAI(
      {
        licenseKey: config.globalSettings.licenseKey,
        model: config.model,
        licenseInstances: config.globalSettings.licenseInstances,
        licenseDetail: config.globalSettings.licenseDetail,
        language: config.globalSettings.language,
        dalleStyle: config.settings.dalleStyle || 'vivid',
        temperature: config.settings.temperature,
        topP: config.settings.topP,
        maxOutputTokens: config.settings.maxTokens,
        stream: config.settings.stream,
      },
      config.config,
      config.dependencies
    )
  },
  getDisplayName: (modelId, providerSettings, sessionType) => {
    if (sessionType === 'picture') {
      return 'Chatbox AI'
    }
    return `Chatbox AI (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
