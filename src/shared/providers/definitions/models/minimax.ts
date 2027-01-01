import OpenAICompatible, { type OpenAICompatibleSettings } from '../../../models/openai-compatible'
import type { TranscriptionEndpoint } from '../../../models/transcription'
import type { ModelDependencies } from '../../../types/adapters'
import { normalizeOpenAIApiHostAndPath } from '../../../utils/llm_utils'

interface Options extends OpenAICompatibleSettings {
  name: string
  transcriptionApi?: TranscriptionEndpoint['api']
}

export default class MiniMax extends OpenAICompatible {
  public name: string
  public options: Options

  constructor(options: Options, dependencies: ModelDependencies) {
    const { apiHost } = normalizeOpenAIApiHostAndPath(options)
    const normalizedOptions = { ...options, apiHost, includeUsage: options.includeUsage ?? true }
    super(normalizedOptions, dependencies)
    this.name = options.name
    this.options = normalizedOptions
  }

  protected getTranscriptionEndpoint() {
    return {
      ...super.getTranscriptionEndpoint(),
      api: this.options.transcriptionApi,
    }
  }
}
