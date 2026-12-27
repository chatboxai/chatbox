import {
  type ModelProvider,
  ModelProviderEnum,
  ModelProviderType,
  type ProviderModelInfo,
  type ProviderSettings,
  type Settings,
} from '../types'
import { applyGitHubCopilotModelMetadata } from './definitions/github-copilot-routing'

/**
 * Maps a provider's type (its API family) to the model API style. ChatboxAI, custom
 * providers, and built-in proxy providers (e.g. github-copilot) carry no reasoning
 * semantics in their provider id, so reasoning-control support is judged by API style
 * (derived from the provider type) + model id.
 *
 * Single source of truth shared by:
 *  - getModel() (request side, stamps `model.apiStyle` when missing)
 *  - useReasoningControlState (UI side, fills the reasoning control's model info)
 * so both paths resolve the same effective provider.
 */
export const API_STYLE_BY_PROVIDER_TYPE: Partial<Record<ModelProviderType, ProviderModelInfo['apiStyle']>> = {
  [ModelProviderType.Claude]: 'anthropic',
  [ModelProviderType.Gemini]: 'google',
  [ModelProviderType.OpenAIResponses]: 'openai-responses',
  [ModelProviderType.OpenAI]: 'openai',
}

export function apiStyleFromProviderType(
  type: ModelProviderType | string | undefined
): ProviderModelInfo['apiStyle'] | undefined {
  return type ? API_STYLE_BY_PROVIDER_TYPE[type as ModelProviderType] : undefined
}

export type CustomProviderApiType =
  | ModelProviderType.OpenAI
  | ModelProviderType.OpenAIResponses
  | ModelProviderType.Claude
  | ModelProviderType.Gemini

export const CUSTOM_PROVIDER_API_TYPES: readonly CustomProviderApiType[] = [
  ModelProviderType.OpenAI,
  ModelProviderType.OpenAIResponses,
  ModelProviderType.Claude,
  ModelProviderType.Gemini,
]

export const CUSTOM_API_TYPE_NAMES: Record<CustomProviderApiType, string> = {
  [ModelProviderType.OpenAI]: 'OpenAI',
  [ModelProviderType.OpenAIResponses]: 'OpenAI Responses',
  [ModelProviderType.Claude]: 'Claude',
  [ModelProviderType.Gemini]: 'Gemini',
}

export function providerTypeFromApiStyle(apiStyle: ProviderModelInfo['apiStyle']): CustomProviderApiType | undefined {
  switch (apiStyle) {
    case 'anthropic':
      return ModelProviderType.Claude
    case 'google':
      return ModelProviderType.Gemini
    case 'openai-responses':
      return ModelProviderType.OpenAIResponses
    case 'openai':
      return ModelProviderType.OpenAI
    default:
      return undefined
  }
}

export function asCustomProviderApiType(type: ModelProviderType | string | undefined): CustomProviderApiType {
  return CUSTOM_PROVIDER_API_TYPES.find((candidate) => candidate === type) ?? ModelProviderType.OpenAI
}

export function customProviderApiTypes(
  primaryType: ModelProviderType | string | undefined,
  providerSetting: Pick<ProviderSettings, 'endpoints'> | undefined
): CustomProviderApiType[] {
  const primary = asCustomProviderApiType(primaryType)
  return [
    primary,
    ...CUSTOM_PROVIDER_API_TYPES.filter((type) => type !== primary && providerSetting?.endpoints?.[type]?.apiHost),
  ]
}

export function customProviderEndpointTypes(
  primaryType: ModelProviderType | string | undefined,
  providerSetting: Pick<ProviderSettings, 'endpoints'> | undefined
): CustomProviderApiType[] {
  const primary = asCustomProviderApiType(primaryType)
  return CUSTOM_PROVIDER_API_TYPES.filter(
    (type) => type !== primary && providerSetting?.endpoints?.[type] !== undefined
  )
}

export function settingsWithModelApiStyle(
  settings: Settings,
  providerId: string,
  modelId: string,
  apiStyle: ProviderModelInfo['apiStyle']
): Settings {
  const providerSetting = settings.providers?.[providerId]
  const models = providerSetting?.models ?? []
  const saved = models.find((model) => model.modelId === modelId)
  const { apiStyle: _savedApiStyle, ...savedWithoutApiStyle } = saved ?? { modelId }
  const edited: ProviderModelInfo = apiStyle ? { ...savedWithoutApiStyle, apiStyle } : savedWithoutApiStyle
  return {
    ...settings,
    providers: {
      ...settings.providers,
      [providerId]: {
        ...providerSetting,
        models: saved ? models.map((model) => (model === saved ? edited : model)) : [...models, edited],
      },
    },
  }
}

export interface CustomProviderRoute {
  type: CustomProviderApiType
  apiHost: string
  apiPath: string
  model: ProviderModelInfo
}

export function resolveCustomProviderRoute(params: {
  primaryType: ModelProviderType | string | undefined
  providerSetting: Pick<ProviderSettings, 'endpoints'> | undefined
  apiHost: string
  apiPath: string
  model: ProviderModelInfo
}): CustomProviderRoute {
  const primary = asCustomProviderApiType(params.primaryType)
  const requested = providerTypeFromApiStyle(params.model.apiStyle)
  const endpoint = requested && requested !== primary ? params.providerSetting?.endpoints?.[requested] : undefined
  const apiHost = endpoint?.apiHost?.trim()
  if (requested && endpoint && apiHost) {
    return { type: requested, apiHost, apiPath: endpoint.apiPath?.trim() || '', model: params.model }
  }
  return {
    type: primary,
    apiHost: params.apiHost,
    apiPath: params.apiPath,
    model: { ...params.model, apiStyle: API_STYLE_BY_PROVIDER_TYPE[primary] },
  }
}

/**
 * Resolve the API style used for reasoning controls and request routing.
 * Proxy providers such as GitHub Copilot overwrite the provider-type fallback
 * from the model id so catalog/stored records match the wire protocol.
 */
export function withResolvedModelApiStyle(
  model: ProviderModelInfo,
  options: { providerId?: string; providerType?: string }
): ProviderModelInfo {
  if (options.providerId === 'github-copilot') {
    return applyGitHubCopilotModelMetadata(model)
  }
  if (model.apiStyle) return model
  const apiStyle = apiStyleFromProviderType(options.providerType)
  return apiStyle ? { ...model, apiStyle } : model
}

/**
 * Bedrock shares `apiStyle === 'anthropic'` with direct Anthropic routes (same
 * model family, same reasoning-control semantics) but speaks the Converse wire
 * protocol: reasoning replay metadata lives under the `bedrock` provider
 * namespace instead of `anthropic`, and empty text blocks between thinking
 * blocks must be preserved rather than dropped. Anything that decides per wire
 * protocol (reasoning history replay, block-structure handling) must branch on
 * this predicate, not on `apiStyle` alone.
 */
export function usesBedrockConverseProtocol(provider: ModelProvider | undefined): boolean {
  return provider === ModelProviderEnum.Bedrock
}
