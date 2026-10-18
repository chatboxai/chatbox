import {
  findModelAcrossRegistry,
  findModelInRegistry,
  pickUnambiguousContextWindow,
} from '@shared/model-registry/enrich'
import type { ModelRegistryData } from '@shared/model-registry/types'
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

// ===== Backward-compatible API (replaces model-context) =====

const DEFAULT_CONTEXT_WINDOW = 96_000

/** Cross-provider context window under the shared rule: the most specific matches must agree. */
function getAnyProviderContextWindow(modelId: string, registry: ModelRegistryData): number | null {
  return pickUnambiguousContextWindow(findModelAcrossRegistry(modelId, registry)) ?? null
}

function getProviderContextWindow(modelId: string, providerId: string, registry: ModelRegistryData): number | null {
  const providerRegistry = registry[providerId]
  if (!providerRegistry) return null

  const meta = findModelInRegistry(modelId, providerRegistry)
  return meta && meta.contextWindow > 0 ? meta.contextWindow : null
}

async function resolveAfterUnknownModelRefresh(
  current: number | null,
  lookup: (registry: ModelRegistryData) => number | null
): Promise<number | null> {
  if (current !== null) return current
  const refreshed = requestUnknownModelRegistryRefresh()
  if (!refreshed) return current
  return lookup(await refreshed)
}

/**
 * Get model context window synchronously.
 * Backward-compatible with the old model-context module.
 * A cache miss kicks off a models.dev refresh without waiting for the 7-day TTL.
 */
export function getModelContextWindowSync(modelId: string): number | null {
  if (!modelId) return null
  const matches = findModelAcrossRegistry(modelId, getRegistrySync())
  if (matches.length === 0) {
    void requestUnknownModelRegistryRefresh()
  }
  return pickUnambiguousContextWindow(matches) ?? null
}

export function getProviderModelContextWindowSync(providerId: string, modelId: string): number | null {
  if (!providerId || !modelId) return null
  const result = getProviderContextWindow(modelId, providerId, getRegistrySync())
  if (result === null) {
    void requestUnknownModelRegistryRefresh()
  }
  return result
}

/**
 * Get model context window asynchronously (triggers fetch if cache stale or the model is missing).
 * Backward-compatible with the old model-context module.
 */
export async function getModelContextWindow(modelId: string): Promise<number | null> {
  if (!modelId) return null
  const lookup = (registry: ModelRegistryData) => getAnyProviderContextWindow(modelId, registry)
  return resolveAfterUnknownModelRefresh(lookup(await getRegistry()), lookup)
}

export async function getProviderModelContextWindow(providerId: string, modelId: string): Promise<number | null> {
  if (!providerId || !modelId) return null
  const lookup = (registry: ModelRegistryData) => getProviderContextWindow(modelId, providerId, registry)
  return resolveAfterUnknownModelRefresh(lookup(await getRegistry()), lookup)
}

/**
 * Get model context window with a default fallback.
 * Backward-compatible with the old model-context module.
 */
export function getModelContextWindowWithDefault(modelId: string): number {
  return getModelContextWindowSync(modelId) ?? DEFAULT_CONTEXT_WINDOW
}

/**
 * Prefetch model context data in the background.
 * Backward-compatible with the old model-context module.
 */
export function prefetchModelContextData(): void {
  prefetchModelRegistry().catch((error: unknown) => {
    console.error('[model-registry] Prefetch failed:', error)
  })
}

export function useModelRegistryVersion(): number {
  return useSyncExternalStore(subscribeRegistry, getRegistryVersion, getRegistryVersion)
}

export { DEFAULT_CONTEXT_WINDOW }
