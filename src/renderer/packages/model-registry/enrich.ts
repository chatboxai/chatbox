import { findModelInRegistry } from '@shared/model-registry/enrich'
import type { ModelMetadata } from '@shared/model-registry/types'
import { resolveProviderModelInfo } from '@shared/providers/model-config'
import type { ProviderModelInfo } from '@shared/types'
import { getRegistrySync } from './fetch'

/** Resolve the UI model list through the same defaults, catalog and capability policy as getModel(). */
export function enrichModelsFromRegistry(models: ProviderModelInfo[], chatboxProviderId: string): ProviderModelInfo[] {
  const registryData = getRegistrySync()
  const providerRegistry = registryData[chatboxProviderId]

  return models.map((model) =>
    resolveProviderModelInfo(
      model,
      chatboxProviderId,
      providerRegistry ? findModelInRegistry(model.modelId, providerRegistry) : undefined
    )
  )
}

/**
 * Get all models from the registry for a given provider.
 * Used as fallback when provider API listModels() fails.
 */
export function getProviderModelsFromRegistry(chatboxProviderId: string): ProviderModelInfo[] {
  const registryData = getRegistrySync()
  const providerRegistry = registryData[chatboxProviderId]

  if (!providerRegistry) return []

  return Object.values(providerRegistry).map(metadataToProviderModelInfo)
}

/**
 * Get recently released models from registry that are NOT in the curated list.
 * Used to show "New" models when user clicks Fetch.
 *
 * @param chatboxProviderId - The Chatbox provider ID
 * @param curatedModelIds - The curated model ID list for this provider
 * @param existingModelIds - Model IDs already in the user's list
 * @param recentMonths - How many months back to consider "recent" (default: 6)
 */
export function getDiscoveredModels(
  chatboxProviderId: string,
  curatedModelIds: string[],
  existingModelIds: string[],
  recentMonths = 6
): ProviderModelInfo[] {
  const registryData = getRegistrySync()
  const providerRegistry = registryData[chatboxProviderId]

  if (!providerRegistry) return []

  const curatedSet = new Set(curatedModelIds.map((id) => id.toLowerCase()))
  const existingSet = new Set(existingModelIds.map((id) => id.toLowerCase()))

  const cutoffDate = new Date()
  cutoffDate.setMonth(cutoffDate.getMonth() - recentMonths)
  const cutoffStr = cutoffDate.toISOString().slice(0, 10) // "YYYY-MM-DD"

  return Object.values(providerRegistry)
    .filter((meta) => {
      const idLower = meta.modelId.toLowerCase()
      // Skip curated and already-existing models
      if (curatedSet.has(idLower) || existingSet.has(idLower)) return false
      // Skip deprecated models
      if (meta.status === 'deprecated') return false
      // Skip non-chat models (embedding, rerank)
      if (meta.type !== 'chat') return false
      // Only include recently released models
      if (!meta.releaseDate || meta.releaseDate < cutoffStr) return false
      return true
    })
    .map((meta) => ({
      ...metadataToProviderModelInfo(meta),
      labels: ['new'],
    }))
}

/**
 * Convert internal ModelMetadata to ProviderModelInfo.
 */
function metadataToProviderModelInfo(meta: ModelMetadata): ProviderModelInfo {
  return {
    modelId: meta.modelId,
    type: meta.type,
    nickname: meta.name,
    capabilities: [...meta.capabilities],
    contextWindow: meta.contextWindow,
    maxOutput: meta.maxOutput,
  }
}
