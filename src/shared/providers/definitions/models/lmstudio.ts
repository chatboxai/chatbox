import OpenAICompatible, { type OpenAICompatibleSettings } from '../../../models/openai-compatible'
import type { ProviderModelInfo } from '../../../types'
import type { ModelDependencies } from '../../../types/adapters'
import { normalizeOpenAIApiHostAndPath } from '../../../utils/llm_utils'

interface Options extends OpenAICompatibleSettings {}

type LMStudioReasoningOption = NonNullable<ProviderModelInfo['reasoningOptions']>[number]

interface LMStudioNativeModel {
  type?: 'llm' | 'vlm' | 'embedding' | 'decision' | string
  key?: string
  display_name?: string | null
  max_context_length?: number | null
  capabilities?: {
    vision?: boolean
    trained_for_tool_use?: boolean
    reasoning?: {
      allowed_options?: string[]
      default?: string
    }
  }
}

interface LMStudioNativeModelsResponse {
  models?: LMStudioNativeModel[]
}

const REASONING_OPTIONS: readonly LMStudioReasoningOption[] = ['off', 'on', 'low', 'medium', 'high']

function toReasoningOptions(allowed: string[] | undefined): LMStudioReasoningOption[] | undefined {
  if (!allowed) return undefined
  const options = REASONING_OPTIONS.filter((option) => allowed.includes(option))
  return options.length > 0 ? options : undefined
}

/** Maps the native `/api/v1/models` payload onto Chatbox's provider model shape. */
export function mapLMStudioNativeModels(json: LMStudioNativeModelsResponse): ProviderModelInfo[] {
  return (json.models ?? []).flatMap((item) => {
    if (!item.key) return []
    // Decision models are internal routing helpers, not chat/embedding targets.
    if (item.type === 'decision') return []

    const capabilities: NonNullable<ProviderModelInfo['capabilities']> = []
    if (item.capabilities?.vision) capabilities.push('vision')
    if (item.capabilities?.trained_for_tool_use) capabilities.push('tool_use')
    if (item.capabilities?.reasoning) capabilities.push('reasoning')

    const model: ProviderModelInfo = {
      modelId: item.key,
      type: item.type === 'embedding' ? 'embedding' : 'chat',
    }
    if (item.display_name) model.nickname = item.display_name
    if (capabilities.length > 0) model.capabilities = capabilities
    if (item.max_context_length) model.contextWindow = item.max_context_length

    const reasoningOptions = toReasoningOptions(item.capabilities?.reasoning?.allowed_options)
    if (reasoningOptions) model.reasoningOptions = reasoningOptions

    return [model]
  })
}

/**
 * LM Studio exposes the model list twice: the OpenAI-compatible `/v1/models`
 * (ids only) and the native `/api/v1/models` (ids plus capabilities, including
 * the reasoning settings the loaded template actually supports). We use the
 * native endpoint so the reasoning control can appear for local models, whose
 * ids are arbitrary and cannot be matched against a hardcoded list.
 */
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
        // LM Studio only sends usage in a streamed response when asked
        // (stream_options.include_usage); token counters and tokens/s need it.
        includeUsage: true,
      },
      dependencies
    )
    this.options = {
      ...options,
      apiKey: '',
      apiHost,
    }
  }

  public async listModels(): Promise<ProviderModelInfo[]> {
    try {
      const models = await this.fetchNativeModels()
      if (models.length > 0) return models
    } catch (error) {
      console.warn('Failed to list LM Studio native models, falling back to /v1/models', error)
    }
    return super.listModels()
  }

  private getNativeApiBase() {
    const apiHost = this.options.apiHost.replace(/\/+$/, '')
    return apiHost.endsWith('/v1') ? apiHost.slice(0, -'/v1'.length) : apiHost
  }

  private async fetchNativeModels(): Promise<ProviderModelInfo[]> {
    const response = await this.dependencies.request.apiRequest({
      url: `${this.getNativeApiBase()}/api/v1/models`,
      method: 'GET',
      headers: { Authorization: `Bearer ${this.options.apiKey}` },
      useProxy: this.options.useProxy,
    })
    const json: LMStudioNativeModelsResponse = await response.json()
    return mapLMStudioNativeModels(json)
  }
}
