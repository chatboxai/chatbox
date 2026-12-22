import { assertFreeDesktopProvider } from '../models/free-desktop-policy'
import { ModelProviderNotFoundError } from '../models/errors'
import type { ModelInterface } from '../models/types'
import { isUsingOAuth, mergeSharedOAuthProviderSettings, resolveEffectiveApiKey } from '../oauth'
import type { PlatformType } from '../platform'
import type { Config, ProviderModelInfo, SessionSettings, Settings } from '../types'
import type { ModelDependencies } from '../types/adapters'
import { resolveCustomProviderRoute, withResolvedModelApiStyle } from './api-style'
import './builtin-registration'
import { resolveProviderModelInfo } from './model-config'
import { bindReasoningReplaySource } from './reasoning-replay-source'
import {
  clearProviderRegistry,
  defineProvider,
  getAllProviders,
  getProviderDefinition,
  getProviderDisplayName,
  getSystemProviders,
  hasProvider,
  isProviderAvailableOnPlatform,
} from './registry'
import type { CreateModelConfig, ProviderDefinition, ProviderDefinitionInput } from './types'
import { createCustomProviderModel } from './utils'

export { type ProviderCatalogProjection, projectProviderCatalog } from './catalog'

export {
  clearProviderRegistry,
  defineProvider,
  getAllProviders,
  getProviderDefinition,
  getProviderDisplayName,
  getSystemProviders,
  hasProvider,
  isProviderAvailableOnPlatform,
}
export type { CreateModelConfig, ProviderDefinition, ProviderDefinitionInput }

export function isBuiltinProviderId(providerId: string): boolean {
  return !!getProviderDefinition(providerId)
}

export function getBuiltinProviderIds(): string[] {
  return getSystemProviders().map((provider) => provider.id)
}

/**
 * Get provider settings from session and global settings.
 * This is a helper function that extracts and formats provider-related settings.
 */
export function getProviderSettings(
  setting: SessionSettings,
  globalSettings: Settings,
  platformType: PlatformType = 'desktop'
) {
  console.debug('getProviderSettings', setting.provider, setting.modelId)
  const provider = setting.provider
  if (!provider) {
    throw new Error('Model provider must not be empty.')
  }

  const registryProviders = getSystemProviders()
  const providerBaseInfo = [...registryProviders, ...(globalSettings.customProviders || [])].find(
    (p) => p.id === provider
  )

  if (!providerBaseInfo) {
    throw new ModelProviderNotFoundError(provider)
  }
  const providerSetting = mergeSharedOAuthProviderSettings(provider, globalSettings.providers)
  // When OAuth is active, use the provider's default API host (OAuth tokens are issued for specific endpoints)
  const isOAuthActive = isUsingOAuth(providerSetting, platformType)
  const formattedApiHost = (
    (isOAuthActive ? '' : providerSetting.apiHost) ||
    providerBaseInfo.defaultSettings?.apiHost ||
    ''
  ).trim()
  assertFreeDesktopProvider(provider, formattedApiHost, setting.modelId, providerSetting.useProxy)
  return {
    providerSetting,
    formattedApiHost,
    providerBaseInfo,
  }
}

/**
 * Get the model configuration from provider settings or defaults.
 */
function getModelConfig(settings: SessionSettings, globalSettings: Settings, provider: string): ProviderModelInfo {
  const providerSetting = globalSettings.providers?.[provider] || {}
  const storedModel = providerSetting.models?.find((m) => m.modelId === settings.modelId)
  return {
    ...resolveProviderModelInfo(storedModel ?? { modelId: settings.modelId ?? '' }, provider),
    providerId: provider,
  }
}

/**
 * Fills `model.apiStyle` from the provider's type when the model does not carry one,
 * mirroring the renderer's `withProviderApiStyleFallback`. This lets reasoning-control
 * support be judged by API style + model id for providers that proxy upstream models
 * (custom providers and built-in proxies like github-copilot whose id carries no
 * reasoning semantics). For built-in providers that resolve reasoning by their own id,
 * apiStyle is ignored, so stamping it is a harmless no-op.
 */
function withReasoningApiStyle(
  model: ProviderModelInfo,
  providerType: string | undefined,
  providerId?: string
): ProviderModelInfo {
  return withResolvedModelApiStyle(model, { providerId, providerType })
}

/**
 * New getModel() implementation using the provider registry.
 *
 * This function checks if a provider is registered in the registry.
 * If found, it uses the registered createModel() factory function.
 * For custom providers (user-created), it uses createCustomProviderModel().
 */
export function getModel(
  settings: SessionSettings,
  globalSettings: Settings,
  config: Config,
  dependencies: ModelDependencies
): ModelInterface {
  console.debug('getModel (registry)', settings.provider, settings.modelId)

  const provider = settings.provider
  if (!provider) {
    throw new Error('Model provider must not be empty.')
  }

  // Check if provider is registered in the new registry
  const providerDefinition = getProviderDefinition(provider)

  if (providerDefinition) {
    // Provider is registered - use the new registry-based approach
    const { providerSetting, formattedApiHost, providerBaseInfo } = getProviderSettings(
      settings,
      globalSettings,
      dependencies.platformType || 'desktop'
    )
    const model = withReasoningApiStyle(
      getModelConfig(settings, globalSettings, provider),
      providerBaseInfo.type,
      provider
    )
    const formattedApiPath = providerSetting.apiPath || providerBaseInfo.defaultSettings?.apiPath || ''
    const effectiveApiKey = resolveEffectiveApiKey(providerSetting, dependencies.platformType || 'desktop')

    const createConfig: CreateModelConfig = {
      settings,
      globalSettings,
      config,
      dependencies,
      providerSetting,
      formattedApiHost,
      formattedApiPath,
      model,
      effectiveApiKey,
    }

    return bindReasoningReplaySource(providerDefinition.createModel(createConfig), createConfig)
  }

  // Provider not registered - check if it's a custom provider
  const { providerSetting, formattedApiHost, providerBaseInfo } = getProviderSettings(
    settings,
    globalSettings,
    dependencies.platformType || 'desktop'
  )
  const model = withReasoningApiStyle(
    getModelConfig(settings, globalSettings, provider),
    providerBaseInfo.type,
    provider
  )

  if (providerBaseInfo.isCustom) {
    const route = resolveCustomProviderRoute({
      primaryType: providerBaseInfo.type,
      providerSetting,
      apiHost: formattedApiHost,
      apiPath: providerSetting.apiPath || providerBaseInfo.defaultSettings?.apiPath || '',
      model,
    })
    const effectiveApiKey = resolveEffectiveApiKey(providerSetting, dependencies.platformType || 'desktop')
    const createConfig: CreateModelConfig = {
      settings,
      globalSettings,
      config,
      dependencies,
      providerSetting,
      formattedApiHost: route.apiHost,
      formattedApiPath: route.apiPath,
      model: route.model,
      effectiveApiKey,
    }
    const customModel = bindReasoningReplaySource(
      createCustomProviderModel(createConfig, route.type, dependencies),
      createConfig
    )
    customModel.configuredApiHost = route.apiHost
    customModel.directoryListingId = providerBaseInfo.directoryListingId
    return customModel
  }

  throw new ModelProviderNotFoundError(provider)
}
