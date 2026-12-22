import { isAllowedDesktopModel, isFreeDesktopProviderId } from '../models/free-desktop-policy'
import { isUsingOAuth } from '../oauth'
import type { PlatformType } from '../platform'
import { ModelProviderEnum, type ProviderModelInfo, type Settings } from '../types'
import { resolveProviderModelInfo } from './model-config'
import { getAllProviders, isProviderAvailableOnPlatform } from './registry'

export interface ProviderCatalogProjection {
  id: string
  name: string
  description?: string
  isCustom: boolean
  configured: boolean
  runtimeSupported: boolean
  selectable: boolean
  /** Resolved with resolveProviderModelInfo; write provider settings from the persisted list instead. */
  models: ProviderModelInfo[]
}

function hasCredentials(
  settings: NonNullable<Settings['providers']>[string] | undefined,
  platform: PlatformType
): boolean {
  if (!settings) return false
  return Boolean(
    settings.apiKey?.trim() ||
      settings.accessKey?.trim() ||
      settings.secretKey?.trim() ||
      isUsingOAuth(settings, platform)
  )
}

/**
 * Host-neutral Provider projection for settings UIs.
 *
 * Catalog membership, persisted configuration, runtime support and model
 * selectability are deliberately represented as separate states.
 */
export function projectProviderCatalog(settings: Settings, platform: PlatformType): ProviderCatalogProjection[] {
  const builtins = getAllProviders().filter((definition) => isFreeDesktopProviderId(definition.id)).map((definition) => {
    const persisted = settings.providers?.[definition.id]
    const excluded = new Set(persisted?.excludedModels ?? [])
    const models = (persisted?.models ?? definition.defaultSettings?.models ?? [])
      .filter((model) => !excluded.has(model.modelId) && isAllowedDesktopModel(definition.id, model.modelId))
      .map((model) => resolveProviderModelInfo(model, definition.id))
    const configured =
      (definition.id === ModelProviderEnum.ChatboxAI && Boolean(settings.licenseKey?.trim())) ||
      hasCredentials(persisted, platform) ||
      Boolean(persisted?.models?.length)
    const runtimeSupported = isProviderAvailableOnPlatform(definition.id, platform)
    return {
      id: definition.id,
      name: definition.name,
      description: definition.description,
      isCustom: false,
      configured,
      runtimeSupported,
      selectable: configured && runtimeSupported && models.length > 0,
      models,
    }
  })

  return builtins
}
