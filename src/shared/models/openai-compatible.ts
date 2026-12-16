import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { extractReasoningMiddleware, wrapLanguageModel } from 'ai'
import type { ProviderModelInfo } from '../types'
import type { ModelDependencies } from '../types/adapters'
import AbstractAISDKModel from './abstract-ai-sdk'
import { ApiError } from './errors'
import { looksLikeEmbeddingModel } from './model-type'
import type { CallChatCompletionOptions, ModelInterface } from './types'
import { createFetchWithProxy } from './utils/fetch-proxy'
import { createOpenAIChatCompletionSseFetch } from './utils/openai-chat-sse-termination'

export interface OpenAICompatibleSettings {
  apiKey: string
  apiHost: string
  model: ProviderModelInfo
  temperature?: number
  topP?: number
  useProxy?: boolean
  maxOutputTokens?: number
  stream?: boolean
  customFetch?: typeof globalThis.fetch
  headers?: Record<string, string>
  listModelsFallback?: ProviderModelInfo[]
}

export default abstract class OpenAICompatible extends AbstractAISDKModel implements ModelInterface {
  public name = 'OpenAI Compatible'

  constructor(
    public options: OpenAICompatibleSettings,
    dependencies: ModelDependencies
  ) {
    super(options, dependencies)
  }

  protected getCallSettings(options: CallChatCompletionOptions) {
    const openAICompatibleOptions = options.providerOptions?.openaiCompatible
    const providerOptions = openAICompatibleOptions
      ? {
          openaiCompatible: openAICompatibleOptions,
          [getOpenAICompatibleProviderOptionsKey(this.name)]: openAICompatibleOptions,
        }
      : undefined

    return {
      temperature: this.options.temperature,
      topP: this.options.topP,
      maxOutputTokens: this.options.maxOutputTokens,
      providerOptions,
    }
  }

  static isSupportTextEmbedding() {
    return true
  }

  protected getProvider() {
    const fetch = this.options.customFetch || createFetchWithProxy(this.options.useProxy, this.dependencies)
    return createOpenAICompatible({
      name: this.name,
      apiKey: this.options.apiKey,
      baseURL: this.options.apiHost,
      fetch: createOpenAIChatCompletionSseFetch(fetch),
    })
  }

  protected getTranscriptionEndpoint() {
    return {
      baseURL: this.options.apiHost,
      apiKey: this.options.apiKey,
      headers: this.options.headers,
      fetch: this.options.customFetch || createFetchWithProxy(this.options.useProxy, this.dependencies),
    }
  }

  protected getChatModel() {
    const provider = this.getProvider()
    return wrapLanguageModel({
      model: provider.languageModel(this.options.model.modelId),
      middleware: extractReasoningMiddleware({ tagName: 'think' }),
    })
  }

  public async listModels(): Promise<ProviderModelInfo[]> {
    return await fetchRemoteModels(
      {
        apiHost: this.options.apiHost,
        apiKey: this.options.apiKey,
        useProxy: this.options.useProxy,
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

export function getOpenAICompatibleProviderOptionsKey(name: string) {
  return name.split('.')[0].trim()
}

interface ListModelsResponse {
  object: 'list'
  data: {
    id: string
    object: 'model'
    created: number
    owned_by?: string
    // OpenRouter specific fields
    name?: string
    context_length?: number
    architecture?: {
      input_modalities?: string[]
      output_modalities?: string[]
      tokenizer?: string
    }
    pricing?: {
      prompt?: string
      completion?: string
      image?: string
      request?: string
      web_search?: string
      internal_reasoning?: string
    }
    top_provider?: {
      is_moderated?: boolean
    }
    canonical_slug?: string
    hugging_face_id?: string
    per_request_limits?: Record<string, unknown>
    supported_parameters?: string[]
    supported_reasoning_efforts?: string[]
  }[]
}

export async function fetchRemoteModels(
  params: {
    apiHost: string
    apiKey: string
    useProxy?: boolean
    extraHeaders?: Record<string, string>
    customFetch?: typeof globalThis.fetch
  },
  dependencies: ModelDependencies
) {
  const headers = {
    Authorization: `Bearer ${params.apiKey}`,
    ...(params.extraHeaders || {}),
  }
  const response = params.customFetch
    ? await params.customFetch(`${params.apiHost}/models`, {
        method: 'GET',
        headers,
      })
    : await dependencies.request.apiRequest({
        url: `${params.apiHost}/models`,
        method: 'GET',
        headers,
        useProxy: params.useProxy,
      })
  const json: ListModelsResponse = await response.json()
  if (!json.data) {
    throw new ApiError(JSON.stringify(json))
  }
  return json.data.map((item) => {
    const modelInfo: ProviderModelInfo = {
      modelId: item.id,
      type: looksLikeEmbeddingModel(item.id) ? 'embedding' : 'chat',
    }

    // Add nickname from OpenRouter name field
    if (item.name) {
      modelInfo.nickname = item.name
    }

    // Add context window if available
    if (item.context_length) {
      modelInfo.contextWindow = item.context_length
    }

    // A catalog entry is complete when it declares both input modalities and supported parameters;
    // an explicit empty list then means the model advertises none of them.
    const inputModalities = item.architecture?.input_modalities
    const supportedParameters = item.supported_parameters
    if (Array.isArray(supportedParameters)) {
      modelInfo.reasoningParameters = supportedParameters.filter(
        (key) => key === 'reasoning_effort' || key === 'enable_thinking'
      )
    }
    if (Array.isArray(item.supported_reasoning_efforts)) {
      modelInfo.reasoningEfforts = item.supported_reasoning_efforts.filter((value) => typeof value === 'string')
    }
    if (Array.isArray(inputModalities) && Array.isArray(supportedParameters)) {
      const capabilities: NonNullable<ProviderModelInfo['capabilities']> = []
      if (inputModalities.includes('image')) {
        capabilities.push('vision')
      }
      // OpenRouter specific
      if (item.pricing?.web_search && item.pricing.web_search !== '0') {
        capabilities.push('web_search')
      }
      if (
        (item.pricing?.internal_reasoning && item.pricing.internal_reasoning !== '0') ||
        supportedParameters.includes('reasoning') ||
        supportedParameters.includes('include_reasoning') ||
        supportedParameters.includes('reasoning_effort')
      ) {
        capabilities.push('reasoning')
      }
      if (supportedParameters.includes('tools')) {
        capabilities.push('tool_use')
      }
      modelInfo.capabilities = capabilities
    }

    return modelInfo
  })
}
