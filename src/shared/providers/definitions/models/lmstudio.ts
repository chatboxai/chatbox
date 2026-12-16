import { fetchLMStudioModels } from '../../../models/lmstudio-models'
import { createJsonTransport } from '../../../models/ollama-models'
import OpenAICompatible, { type OpenAICompatibleSettings } from '../../../models/openai-compatible'
import type { ModelDependencies } from '../../../types/adapters'
import type { ProviderModelInfo } from '../../../types'
import { normalizeOpenAIApiHostAndPath } from '../../../utils/llm_utils'

interface Options extends OpenAICompatibleSettings {}

export default class LMStudio extends OpenAICompatible {
  public name = 'LM Studio'
  public options: Options

  constructor(options: Omit<Options, 'apiKey'>, dependencies: ModelDependencies) {
    const apiHost = normalizeOpenAIApiHostAndPath({ apiHost: options.apiHost }).apiHost
    super(
      {
        apiKey: '',
        apiHost,
        model: options.model,
        temperature: options.temperature,
        topP: options.topP,
        maxOutputTokens: options.maxOutputTokens,
        stream: options.stream,
      },
      dependencies
    )
    this.options = {
      ...options,
      apiKey: '',
      apiHost,
    }
  }

  /** The REST API reports context length and capabilities; older servers only expose the OpenAI-compatible list. */
  public async listModels(): Promise<ProviderModelInfo[]> {
    try {
      const models = await fetchLMStudioModels(
        this.options.apiHost.replace(/\/v1\/?$/, ''),
        createJsonTransport(this.dependencies.request, this.options.useProxy),
        AbortSignal.timeout(10_000)
      )
      return models.map(({ loaded: _loaded, ...model }) => model)
    } catch {
      return super.listModels()
    }
  }
}
