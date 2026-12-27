import {
  type ContextWindowQuery,
  FALLBACK_CONTEXT_WINDOW_TOKENS,
  findModelContextWindow,
} from '@shared/model-registry/context-window'
import { getModelsDevProviderId } from '@shared/model-registry/provider-mapping'
import { useSyncExternalStore } from 'react'
import { enrichModelsFromRegistry, getDiscoveredModels, getProviderModelsFromRegistry } from './enrich'
import {
  fetchAndUpdateRegistry,
  forceRefreshRegistry,
  getRegistry,
  getRegistrySync,
  getRegistryVersion,
  prefetchModelRegistry,
  requestUnknownModelRegistryRefresh,
  subscribeRegistry,
} from './fetch'

// ===== New API =====

export {
  // Fetch & cache
  getRegistrySync,
  getRegistry,
  fetchAndUpdateRegistry,
  forceRefreshRegistry,
  prefetchModelRegistry,
  requestUnknownModelRegistryRefresh,
  // Enrichment
  enrichModelsFromRegistry,
  getProviderModelsFromRegistry,
  getDiscoveredModels,
}

// ===== Context windows =====

/** A catalog refresh can only reveal context windows for providers with a models.dev catalog. */
function catalogCanResolve(query: ContextWindowQuery): boolean {
  return (
    !(query.contextWindow && query.contextWindow > 0) &&
    Boolean(query.providerId && getModelsDevProviderId(query.providerId))
  )
}

/**
 * The known context window for a model, or null.
 * A catalog miss kicks off a models.dev refresh without waiting for the 7-day TTL.
 */
export function getModelContextWindowSync(query: ContextWindowQuery): number | null {
  const result = findModelContextWindow(query, getRegistrySync())
  if (result === undefined && catalogCanResolve(query)) {
    void requestUnknownModelRegistryRefresh()
  }
  return result ?? null
}

/** The context window to budget a request against, using the shared fallback when none is known. */
export function resolveModelContextWindowSync(query: ContextWindowQuery): number {
  return getModelContextWindowSync(query) ?? FALLBACK_CONTEXT_WINDOW_TOKENS
}

export function useModelRegistryVersion(): number {
  return useSyncExternalStore(subscribeRegistry, getRegistryVersion, getRegistryVersion)
}
