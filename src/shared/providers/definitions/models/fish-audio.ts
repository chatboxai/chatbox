import OpenAICompatible, { type OpenAICompatibleSettings } from '../../../models/openai-compatible'
import type { ProviderModelInfo } from '../../../types'
import type { ModelDependencies } from '../../../types/adapters'

export const FISH_AUDIO_MODELS: ProviderModelInfo[] = [{ modelId: 'fish-audio/transcribe-1', type: 'transcription' }]

/** Fish Audio's OpenAI-compatible endpoint, used for speech recognition only. */
export default class FishAudio extends OpenAICompatible {
  public name = 'Fish Audio'

  constructor(options: Omit<OpenAICompatibleSettings, 'apiHost'>, dependencies: ModelDependencies) {
    super({ ...options, apiHost: 'https://api.fish.audio/compat/v1' }, dependencies)
  }

  public async listModels(): Promise<ProviderModelInfo[]> {
    return FISH_AUDIO_MODELS
  }
}
