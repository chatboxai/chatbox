import { getRegistryModelMeta, mergeRegistryModelMetadata } from '../model-registry/enrich'
import type { ModelMetadata } from '../model-registry/types'
import { resolveModelCapabilities } from '../models/capabilities'
import type { ProviderModelInfo } from '../types'
import { getProviderDefinition } from './registry'

/** Fill capabilities added to a built-in model after its settings were persisted. */
export function mergeProviderModelCapabilities(
  storedModel: ProviderModelInfo | undefined,
  defaultModel: ProviderModelInfo | undefined
): ProviderModelInfo | undefined {
  if (!storedModel) return defaultModel
  if (storedModel.capabilities !== undefined || defaultModel?.capabilities === undefined) return storedModel

  return {
    ...storedModel,
    capabilities: defaultModel.capabilities,
  }
}

/**
 * Apply facts reported by a model list (provider API, local service) to a saved entry.
 * Reported capabilities replace saved ones, including an explicit empty list; absent fields and
 * non-positive limits leave saved facts intact. Nickname and an already chosen type stay.
 */
export function applyReportedModelFacts(saved: ProviderModelInfo, reported: ProviderModelInfo): ProviderModelInfo {
  return {
    ...saved,
    ...(!saved.type && reported.type ? { type: reported.type } : {}),
    ...(reported.capabilities !== undefined ? { capabilities: reported.capabilities } : {}),
    ...(reported.contextWindow && reported.contextWindow > 0 ? { contextWindow: reported.contextWindow } : {}),
    ...(reported.maxOutput && reported.maxOutput > 0 ? { maxOutput: reported.maxOutput } : {}),
  }
}

/** Saved list refreshed with reported facts, followed by newly reported models. Saved order and entries stay. */
export function mergeReportedModels(
  saved: readonly ProviderModelInfo[] | undefined,
  reported: readonly ProviderModelInfo[]
): ProviderModelInfo[] {
  const reportedById = new Map<string, ProviderModelInfo>()
  for (const model of reported) {
    const previous = reportedById.get(model.modelId)
    reportedById.set(model.modelId, previous ? applyReportedModelFacts(previous, model) : model)
  }
  const merged = (saved ?? []).map((model) => {
    const found = reportedById.get(model.modelId)
    return found ? applyReportedModelFacts(model, found) : model
  })
  const savedIds = new Set(merged.map((model) => model.modelId))
  return [...merged, ...[...reportedById.values()].filter((model) => !savedIds.has(model.modelId))]
}

/**
 * The resolved model every consumer reads: built-in defaults fill missing saved metadata,
 * provider-scoped catalog facts replace saved facts, then provider capability contracts apply.
 * Capabilities stay `undefined` only when no source knows them and no contract adds any.
 */
export function resolveProviderModelInfo(
  model: ProviderModelInfo,
  providerId: string,
  registryMetadata: ModelMetadata | undefined = getRegistryModelMeta(providerId, model.modelId)
): ProviderModelInfo {
  const defaults = getProviderDefinition(providerId)?.defaultSettings?.models?.find((m) => m.modelId === model.modelId)
  const withDefaults = { ...defaults, ...(mergeProviderModelCapabilities(model, defaults) ?? model) }
  const enriched = mergeRegistryModelMetadata(withDefaults, registryMetadata)
  const capabilities = resolveModelCapabilities(enriched, providerId)
  return {
    ...enriched,
    capabilities: enriched.capabilities === undefined && capabilities.length === 0 ? undefined : capabilities,
  }
}
