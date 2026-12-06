import OpenAICompatible, { type OpenAICompatibleSettings } from '../../../models/openai-compatible'
import { createFetchWithProxy } from '../../../models/utils/fetch-proxy'
import { createReasoningFieldFetch } from '../../../models/utils/reasoning-field-fetch'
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
      // when a tool loop replays a reasoning model's earlier steps (#4041).
      customFetch: createReasoningFieldFetch(
        options.customFetch ?? createFetchWithProxy(options.useProxy, dependencies)
      ),
    }
  }
}
