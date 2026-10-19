import { createJsonTransport, fetchOllamaModels } from '../../../models/ollama-models'
import OpenAICompatible, { type OpenAICompatibleSettings } from '../../../models/openai-compatible'
import { createFetchWithProxy } from '../../../models/utils/fetch-proxy'
import { createOllamaReasoningFetch } from '../../../models/utils/ollama-reasoning-fetch'
import type { ModelDependencies } from '../../../types/adapters'
import { normalizeOpenAIApiHostAndPath } from '../../../utils/llm_utils'

interface OllamaOptions extends OpenAICompatibleSettings {
  ollamaHost: string
}

export default class Ollama extends OpenAICompatible {
  public name = 'Ollama'
  public options: OllamaOptions

  constructor(options: Omit<OllamaOptions, 'apiKey' | 'apiHost'>, dependencies: ModelDependencies) {
    const apiHost = normalizeOpenAIApiHostAndPath({ apiHost: options.ollamaHost }).apiHost
    super(
      {
        apiKey: 'ollama',
        apiHost,
        model: options.model,
        temperature: options.temperature,
        topP: options.topP,
        maxOutputTokens: options.maxOutputTokens,
        stream: options.stream,
        useProxy: options.useProxy,
      },
      dependencies
    )
    this.options = {
      ...options,
      apiKey: 'ollama',
      apiHost,
      customFetch: createOllamaReasoningFetch(
        options.customFetch ?? createFetchWithProxy(options.useProxy, dependencies)
      ),
    }
  }

  public async listModels() {
    const models = await fetchOllamaModels(
      this.options.apiHost.replace(/\/v1\/?$/, ''),
      createJsonTransport(this.dependencies.request, this.options.useProxy),
      AbortSignal.timeout(10_000)
    )
    return models.map(
      ({ sizeBytes: _sizeBytes, loaded: _loaded, runtimeContextWindow: _runtimeContextWindow, ...model }) => model
    )
  }
}
