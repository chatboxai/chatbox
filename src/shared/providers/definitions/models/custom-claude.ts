import { createAnthropic } from '@ai-sdk/anthropic'
import type { LanguageModelV4 } from '@ai-sdk/provider'
import type { ModelMessage } from 'ai'
import AbstractAISDKModel, { type CallSettings } from '../../../models/abstract-ai-sdk'
import { applyAnthropicCacheBreakpoints } from '../../../models/anthropic-cache'
import { ApiError } from '../../../models/errors'
import { CLAUDE_IMAGE_OUTPUT_UNSUPPORTED } from '../../../models/image-api-error'
import type { CallChatCompletionOptions } from '../../../models/types'
import { createFetchWithProxy } from '../../../models/utils/fetch-proxy'
import type { ProviderModelInfo } from '../../../types'
import type { ModelDependencies } from '../../../types/adapters'
import { normalizeClaudeHost } from '../../../utils/llm_utils'
import { normalizeClaudeReasoningOptions } from '../../../utils/reasoning-control'

interface Options {
  apiKey: string
  apiHost: string
  model: ProviderModelInfo
  temperature?: number
  topP?: number
  maxOutputTokens?: number
  stream?: boolean
  useProxy?: boolean
}

export default class CustomClaude extends AbstractAISDKModel {
  public name = 'Custom Claude'

  constructor(
    public options: Options,
    dependencies: ModelDependencies
  ) {
    super(options, dependencies)
    const { apiHost } = normalizeClaudeHost(options.apiHost)
    this.options = { ...options, apiHost }
    this.injectDefaultMetadata = false
  }

  protected getRequestHeaders(_options?: CallChatCompletionOptions): Record<string, string> {
    return {
      'anthropic-dangerous-direct-browser-access': 'true',
    }
  }

  protected getProvider(options?: CallChatCompletionOptions) {
    return createAnthropic({
      baseURL: this.options.apiHost,
      apiKey: this.options.apiKey,
      fetch: createFetchWithProxy(this.options.useProxy, this.dependencies),
      headers: this.getRequestHeaders(options),
    })
  }

  protected getChatModel(options: CallChatCompletionOptions): LanguageModelV4 {
    const provider = this.getProvider(options)
    return provider.languageModel(this.options.model.modelId)
  }

  protected override getImageModel(): never {
    throw new ApiError(CLAUDE_IMAGE_OUTPUT_UNSUPPORTED)
  }

  protected getCallSettings(options: CallChatCompletionOptions): CallSettings {
    const isModelSupportReasoning = this.isSupportReasoning()
    let providerOptions: CallSettings['providerOptions'] = {}
    if (isModelSupportReasoning) {
      providerOptions = {
        anthropic: {
          ...(normalizeClaudeReasoningOptions(this.options.model.modelId, options.providerOptions?.claude) || {}),
        },
      }
    }

    const callSettings: CallSettings = {
      providerOptions,
      maxOutputTokens: this.options.maxOutputTokens,
    }

    if (this.options.temperature !== undefined) {
      callSettings.temperature = this.options.temperature
    } else if (this.options.topP !== undefined) {
      callSettings.topP = this.options.topP
    }

    return callSettings
  }

  protected override prepareRequestMessages(messages: ModelMessage[]): ModelMessage[] {
    return applyAnthropicCacheBreakpoints(messages)
  }

  public async listModels(): Promise<ProviderModelInfo[]> {
    type Response = {
      data: { id: string; type: string }[]
    }
    const url = `${this.options.apiHost}/models?limit=990`
    const res = await this.dependencies.request.apiRequest({
      url: url,
      method: 'GET',
      useProxy: this.options.useProxy,
      headers: {
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
        'x-api-key': this.options.apiKey,
      },
    })
    const json: Response = await res.json()
    if (!json['data']) {
      throw new ApiError(JSON.stringify(json))
    }
    return json['data']
      .filter((item) => item.type === 'model')
      .map((item) => ({
        modelId: item.id,
        type: 'chat',
      }))
  }
}
