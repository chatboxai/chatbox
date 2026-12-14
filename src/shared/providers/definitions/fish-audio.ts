import { ModelProviderEnum, ModelProviderType } from '../../types'
import { defineProvider } from '../registry'
import FishAudio, { FISH_AUDIO_MODELS } from './models/fish-audio'

export const fishAudioProvider = defineProvider({
  id: ModelProviderEnum.FishAudio,
  name: 'Fish Audio',
  type: ModelProviderType.OpenAI,
  description: 'Speech recognition',
  urls: {
    website: 'https://fish.audio/',
    apiKey: 'https://fish.audio/app/api-keys/',
    docs: 'https://docs.fish.audio/developer-guide/compat/migrate-from-openai',
  },
  defaultSettings: {
    models: FISH_AUDIO_MODELS,
  },
  createModel: (config) => {
    return new FishAudio({ apiKey: config.effectiveApiKey, model: config.model }, config.dependencies)
  },
  getDisplayName: (modelId, providerSettings) => {
    return `Fish Audio (${providerSettings?.models?.find((m) => m.modelId === modelId)?.nickname || modelId})`
  },
})
