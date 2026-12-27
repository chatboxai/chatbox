import { findModelAcrossRegistry, findModelInRegistry, getRegistry, pickUnambiguousContextWindow } from './enrich'
import { getModelsDevProviderId } from './provider-mapping'
import type { ModelRegistryData } from './types'

/** Context window assumed for a model whose settings and catalog entries do not state one. */
export const FALLBACK_CONTEXT_WINDOW_TOKENS = 128_000

export interface ContextWindowQuery {
  providerId?: string
  modelId: string
  /** The context window from the model's settings, which takes precedence over catalog data. */
  contextWindow?: number
}

/**
 * The context window known for a model: its settings, then its provider's catalog section.
 * Providers with a models.dev catalog also accept other sections when their most specific
 * matches agree; local and custom providers serve their own models, so another provider's
 * entry for the same id says nothing about them.
 */
export function findModelContextWindow(
  query: ContextWindowQuery,
  registry: ModelRegistryData = getRegistry()
): number | undefined {
  if (query.contextWindow && query.contextWindow > 0) return query.contextWindow
  const { providerId, modelId } = query
  if (!providerId || !modelId) return undefined

  const providerRegistry = registry[providerId]
  const providerMatch = providerRegistry ? findModelInRegistry(modelId, providerRegistry) : undefined
  if (providerMatch && providerMatch.contextWindow > 0) return providerMatch.contextWindow

  if (!getModelsDevProviderId(providerId)) return undefined
  return pickUnambiguousContextWindow(findModelAcrossRegistry(modelId, registry))
}

/** The context window to budget a request against, using the fallback when none is known. */
export function resolveContextWindow(query: ContextWindowQuery, registry: ModelRegistryData = getRegistry()): number {
  return findModelContextWindow(query, registry) ?? FALLBACK_CONTEXT_WINDOW_TOKENS
}
