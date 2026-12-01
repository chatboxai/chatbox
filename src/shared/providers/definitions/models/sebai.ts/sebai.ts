import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import OpenAICompatible, {
  fetchRemoteModels,
  type OpenAICompatibleSettings,
} from '../../../models/openai-compatible'
import { createFetchWithProxy } from '../../../models/utils/fetch-proxy'
import { createOpenAIChatCompletionSseFetch } from '../../../models/utils/openai-chat-sse-termination'
import type { ProviderModelInfo } from '../../../types'
import type { ModelDependencies } from '../../../types/adapters'

interface Options extends OpenAICompatibleSettings {}

/**
 * Seb AI (https://sebaioffical.lovable.app), OpenAI-compatible chat API.
 * Auth is the `X-API-Key` header, NOT Bearer. The base `OpenAICompatible` class only sends
 * `Authorization: Bearer <key>`, so this class overrides `getProvider()` and `listModels()` to add the
 * header. The AI SDK still sends `Bearer <key>` alongside `X-API-Key`; Seb AI must read `X-API-Key` and ignore the extra Bearer header.
 * Base URL is the API root, without `/chat/completions`: the AI SDK appends `/chat/completions` for chat and `/models` for model fetch.
 * `GET <baseURL>/models` returns the 7 models below with no key needed. Do not invent context windows or capabilities.
 */
export default class SebAI extends OpenAICompatible {
  public name = 'Seb AI'
  public options: Options
  constructor(options: Omit<Options, 'apiHost'>, dependencies: ModelDependencies) {
    const apiHost = 'https://sebaioffical.lovable.app/api/sebaiapi'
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
    }
  }

  protected getProvider() {
    const fetch =
      this.options.customFetch || createFetchWithProxy(this.options.useProxy, this.dependencies)
    return createOpenAICompatible({
      name: this.name,
      apiKey: this.options.apiKey,
      baseURL: this.options.apiHost,
      headers: {
        'X-API-Key': this.options.apiKey,
      },
      fetch: createOpenAIChatCompletionSseFetch(fetch),
    })
  }

  public async listModels(): Promise<ProviderModelInfo[]> {
    return await fetchRemoteModels(
      {
        apiHost: this.options.apiHost,
        apiKey: this.options.apiKey,
        useProxy: this.options.useProxy,
        extraHeaders: {
          'X-API-Key': this.options.apiKey,
        },
        customFetch: this.options.customFetch,
      },
      this.dependencies
    ).catch((err) => {
      console.error(err)
      if (this.options.listModelsFallback) {
        return this.options.listModelsFallback
      }
      return []
    })
  }
}
