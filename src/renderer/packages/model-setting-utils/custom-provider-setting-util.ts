import {
  API_STYLE_BY_PROVIDER_TYPE,
  type CustomProviderApiType,
  customProviderApiTypes,
} from '@shared/providers/api-style'
import CustomClaude from '@shared/providers/definitions/models/custom-claude'
import CustomGemini from '@shared/providers/definitions/models/custom-gemini'
import CustomOpenAI from '@shared/providers/definitions/models/custom-openai'
import CustomOpenAIResponses from '@shared/providers/definitions/models/custom-openai-responses'
import {
  type ModelProvider,
  ModelProviderType,
  type ProviderBaseInfo,
  type ProviderModelInfo,
  type ProviderSettings,
  type SessionType,
} from '@shared/types'
import { createModelDependencies } from '@/adapters'
import BaseConfig from './base-config'
import type { ModelSettingUtil } from './interface'

/**
 * Unified setting util for all custom providers.
 * Handles OpenAI, Claude, Gemini, and OpenAIResponses custom provider types.
 */
export default class CustomProviderSettingUtil extends BaseConfig implements ModelSettingUtil {
  public provider: ModelProvider
  private customProviderType: ModelProviderType

  constructor(provider: ModelProvider, customProviderType?: ModelProviderType) {
    super()
    this.provider = provider
    this.customProviderType = customProviderType || ModelProviderType.OpenAI
  }

  async getCurrentModelDisplayName(
    model: string,
    sessionType: SessionType,
    providerSettings?: ProviderSettings,
    providerBaseInfo?: ProviderBaseInfo
  ): Promise<string> {
    const providerName = providerBaseInfo?.name ?? this.getDefaultProviderName()
    const nickname = providerSettings?.models?.find((m) => m.modelId === model)?.nickname
    return `${providerName} (${nickname || model})`
  }

  private getDefaultProviderName(): string {
    switch (this.customProviderType) {
      case ModelProviderType.Claude:
        return 'Custom Claude'
      case ModelProviderType.Gemini:
        return 'Custom Gemini'
      case ModelProviderType.OpenAIResponses:
        return 'Custom OpenAI Responses'
      case ModelProviderType.OpenAI:
      default:
        return 'Custom API'
    }
  }

  private getDefaultModelId(): string {
    switch (this.customProviderType) {
      case ModelProviderType.Claude:
        return 'claude-3-5-sonnet-20241022'
      case ModelProviderType.Gemini:
        return 'gemini-2.0-flash-exp'
      case ModelProviderType.OpenAIResponses:
      case ModelProviderType.OpenAI:
      default:
        return 'gpt-4o-mini'
    }
  }

  protected async listProviderModels(settings: ProviderSettings): Promise<ProviderModelInfo[]> {
    const [primary, ...others] = customProviderApiTypes(this.customProviderType, settings)
    const results = await Promise.allSettled([
      this.listModelsWithApiType(primary, settings, { apiHost: settings.apiHost, apiPath: settings.apiPath }),
      ...others.map((type) =>
        this.listModelsWithApiType(type, settings, settings.endpoints?.[type] ?? {}).then((models) =>
          models.map((model) => ({ ...model, apiStyle: API_STYLE_BY_PROVIDER_TYPE[type] }))
        )
      ),
    ])
    const listed = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []))
    if (listed.length === 0) {
      throw (results[0] as PromiseRejectedResult).reason
    }
    const seen = new Set<string>()
    return listed.flat().filter((model) => {
      if (seen.has(model.modelId)) return false
      seen.add(model.modelId)
      return true
    })
  }

  private async listModelsWithApiType(
    type: CustomProviderApiType,
    settings: ProviderSettings,
    endpoint: { apiHost?: string; apiPath?: string }
  ): Promise<ProviderModelInfo[]> {
    const model = settings.models?.[0] || { modelId: this.getDefaultModelId() }
    const dependencies = await createModelDependencies()
    const options = {
      apiHost: endpoint.apiHost || '',
      apiKey: settings.apiKey || '',
      model,
      temperature: 0,
      useProxy: settings.useProxy,
    }

    switch (type) {
      case ModelProviderType.Claude:
        return new CustomClaude(options, dependencies).listModels()
      case ModelProviderType.Gemini:
        return new CustomGemini(options, dependencies).listModels()
      case ModelProviderType.OpenAIResponses:
        return new CustomOpenAIResponses({ ...options, apiPath: endpoint.apiPath || '' }, dependencies).listModels()
      default:
        return new CustomOpenAI({ ...options, apiPath: endpoint.apiPath || '' }, dependencies).listModels()
    }
  }
}
