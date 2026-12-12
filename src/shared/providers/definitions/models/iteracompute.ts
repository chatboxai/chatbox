import { ApiError } from '../../../models/errors'
import OpenAICompatible, { type OpenAICompatibleSettings } from '../../../models/openai-compatible'
import type { ProviderModelInfo } from '../../../types'
import type { ModelDependencies } from '../../../types/adapters'

export const ITERACOMPUTE_API_HOST = 'https://api.iteracompute.com/v1'

interface Options extends OpenAICompatibleSettings {}

interface IteraComputeModelEntry {
  id: string
  context_window?: number | null
  max_output_tokens?: number | null
  reasoning?: {
    supported?: boolean
  }
  model_disclosure?: {
    request_contract?: {
      gateway_endpoints?: string[]
    }
    model_parameters?: {
      features?: {
        tools?: boolean
        reasoning?: boolean
        vision?: boolean
      }
    }
  }
}

interface IteraComputeModelsResponse {
  object?: string
  data?: IteraComputeModelEntry[]
}

export default class IteraCompute extends OpenAICompatible {
  public name = 'IteraCompute'
  public options: Options

  constructor(options: Omit<Options, 'apiHost'> & { apiHost?: string }, dependencies: ModelDependencies) {
    const apiHost = options.apiHost || ITERACOMPUTE_API_HOST
    super(
      {
        ...options,
        apiHost,
      },
      dependencies
    )
    this.options = {
      ...options,
      apiHost,
    }
  }

  public async listModels(): Promise<ProviderModelInfo[]> {
    try {
      const headers = {
        Authorization: `Bearer ${this.options.apiKey}`,
      }
      const url = `${this.options.apiHost}/models`
      const response = this.options.customFetch
        ? await this.options.customFetch(url, { method: 'GET', headers })
        : await this.dependencies.request.apiRequest({
            url,
            method: 'GET',
            headers,
            useProxy: this.options.useProxy,
          })
      if (!response.ok) {
        const errorText = await response.text()
        throw new ApiError(errorText || `HTTP ${response.status}`)
      }
      const json: IteraComputeModelsResponse = await response.json()
      if (!Array.isArray(json.data)) {
        throw new ApiError(JSON.stringify(json))
      }

      const models: ProviderModelInfo[] = []
      for (const item of json.data) {
        const endpoints = item.model_disclosure?.request_contract?.gateway_endpoints
        if (Array.isArray(endpoints) && endpoints.length > 0 && !endpoints.includes('/v1/chat/completions')) {
          continue
        }

        const modelInfo: ProviderModelInfo = {
          modelId: item.id,
          type: 'chat',
        }
        if (typeof item.context_window === 'number' && item.context_window > 0) {
          modelInfo.contextWindow = item.context_window
        }
        if (typeof item.max_output_tokens === 'number' && item.max_output_tokens > 0) {
          modelInfo.maxOutput = item.max_output_tokens
        }

        const capabilities: NonNullable<ProviderModelInfo['capabilities']> = []
        const features = item.model_disclosure?.model_parameters?.features
        if (features?.vision) {
          capabilities.push('vision')
        }
        if (features?.reasoning || item.reasoning?.supported) {
          capabilities.push('reasoning')
        }
        if (features?.tools) {
          capabilities.push('tool_use')
        }
        if (capabilities.length > 0) {
          modelInfo.capabilities = capabilities
        }

        models.push(modelInfo)
      }

      return models
    } catch (err) {
      console.error(err)
      if (this.options.listModelsFallback) {
        return this.options.listModelsFallback
      }
      return []
    }
  }
}
