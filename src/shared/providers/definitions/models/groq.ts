import OpenAICompatible, { type OpenAICompatibleSettings } from '../../../models/openai-compatible'
import { createFetchWithProxy } from '../../../models/utils/fetch-proxy'
import { createOllamaReasoningFetch } from '../../../models/utils/ollama-reasoning-fetch'
import type { ModelDependencies } from '../../../types/adapters'

interface Options extends OpenAICompatibleSettings {}

export default class Groq extends OpenAICompatible {
  public name = 'Groq'
  public options: Options
  constructor(options: Omit<Options, 'apiHost'>, dependencies: ModelDependencies) {
    const apiHost = 'https://api.groq.com/openai/v1'
    super(
      {
        apiKey: options.apiKey,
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
      apiHost,
      // Groq rejects `reasoning_content` on assistant messages, which the SDK emits
      // when a tool loop replays a reasoning model's earlier steps (#4041). Groq takes
      // `reasoning` there instead (see `reasoning` on the assistant message param in
      // the official groq-python / groq-typescript SDKs), the same rename Ollama needs.
      customFetch: createOllamaReasoningFetch(
        options.customFetch ?? createFetchWithProxy(options.useProxy, dependencies)
      ),
    }
  }
}
