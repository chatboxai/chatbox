import { getRegistryModelMeta, mergeRegistryModelMetadata } from '../model-registry/enrich'
import type { ModelMetadata } from '../model-registry/types'
import { resolveModelCapabilities } from '../models/capabilities'
import type { ModelCapability } from '../models/capability-vocabulary'
import type { ProviderModelInfo, ProviderModelOverrides } from '../types'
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
 * The resolved model every consumer reads. Order, highest first: user overrides, provider capability
 * rules, provider-scoped catalog facts, saved reported facts, built-in defaults. A provider's `enforce`
 * rule still applies over user overrides. Capabilities stay `undefined` only when no source knows them
 * and no rule adds any.
 */
export function resolveProviderModelInfo(
  model: ProviderModelInfo,
  providerId: string,
  registryMetadata: ModelMetadata | undefined = getRegistryModelMeta(providerId, model.modelId)
): ProviderModelInfo {
  const defaults = getProviderDefinition(providerId)?.defaultSettings?.models?.find((m) => m.modelId === model.modelId)
  const withDefaults = { ...defaults, ...(mergeProviderModelCapabilities(model, defaults) ?? model) }
  const enriched = mergeRegistryModelMetadata(withDefaults, registryMetadata)
  const overrides = model.overrides
  const withOverrides: ProviderModelInfo = {
    ...enriched,
    ...(overrides?.contextWindow ? { contextWindow: overrides.contextWindow } : {}),
    ...(overrides?.maxOutput ? { maxOutput: overrides.maxOutput } : {}),
  }
  const capabilities = resolveModelCapabilities(withOverrides, providerId)
  const unknown = overrides?.capabilities === undefined && enriched.capabilities === undefined
  return {
    ...withOverrides,
    capabilities: unknown && capabilities.length === 0 ? undefined : capabilities,
  }
}

/** Fields a model editor shows and lets the user change. */
export interface ModelEditValues {
  modelId: string
  nickname?: string
  type?: ProviderModelInfo['type']
  capabilities?: ProviderModelInfo['capabilities']
  contextWindow?: number
  maxOutput?: number
  apiStyle?: ProviderModelInfo['apiStyle']
  imageGeneration?: boolean
  imageEditing?: boolean
}

/** What both model editors show for a model that does not exist yet. */
export const NEW_MODEL_EDIT_VALUES: ModelEditValues = { modelId: '', type: 'chat', capabilities: [] }

function sameCapabilities(a: ProviderModelInfo['capabilities'], b: ProviderModelInfo['capabilities']): boolean {
  const left = new Set(a ?? [])
  const right = new Set(b ?? [])
  return left.size === right.size && [...left].every((capability) => right.has(capability))
}

function withOverrides(model: ProviderModelInfo, overrides: ProviderModelOverrides): ProviderModelInfo {
  const { overrides: _previous, ...rest } = model
  const entries = Object.entries(overrides).filter(([, value]) => value !== undefined)
  return entries.length ? { ...rest, overrides: Object.fromEntries(entries) as ProviderModelOverrides } : rest
}

/**
 * The saved entry after a model edit. Only fields that differ from what the editor showed are written:
 * nickname and type on the entry, capabilities and limits as user overrides. Clearing a limit removes
 * its override; everything else on the saved entry stays.
 */
export function applyModelEdit(
  saved: ProviderModelInfo | undefined,
  shown: ModelEditValues,
  edited: ModelEditValues
): ProviderModelInfo {
  const nickname = edited.nickname?.trim() || undefined
  const shownNickname = shown.nickname?.trim() || undefined
  const base: ProviderModelInfo = { ...saved, modelId: edited.modelId }
  if (nickname !== shownNickname) base.nickname = nickname
  // Editors show an unset type as chat.
  if ((edited.type ?? 'chat') !== (shown.type ?? 'chat')) base.type = edited.type
  if ('apiStyle' in edited && edited.apiStyle !== shown.apiStyle) base.apiStyle = edited.apiStyle
  if (edited.type === 'image') {
    if (edited.imageGeneration !== undefined) base.imageGeneration = edited.imageGeneration
    if (edited.imageEditing !== undefined) base.imageEditing = edited.imageEditing
  }
  const overrides: ProviderModelOverrides = { ...saved?.overrides }
  if (!sameCapabilities(edited.capabilities, shown.capabilities)) overrides.capabilities = edited.capabilities ?? []
  if (edited.contextWindow !== shown.contextWindow) overrides.contextWindow = edited.contextWindow || undefined
  if (edited.maxOutput !== shown.maxOutput) overrides.maxOutput = edited.maxOutput || undefined
  const result = withOverrides(base, overrides)
  if (result.nickname === undefined) delete result.nickname
  if (result.type === undefined) delete result.type
  if (result.apiStyle === undefined) delete result.apiStyle
  return result
}

/**
 * The saved entry with capabilities a model test confirmed, recorded as user overrides on top of the
 * capabilities currently resolved. Returns the entry unchanged when nothing new was confirmed.
 */
export function withConfirmedCapabilities(
  saved: ProviderModelInfo,
  resolvedCapabilities: ProviderModelInfo['capabilities'],
  confirmed: readonly ModelCapability[]
): ProviderModelInfo {
  const current = resolvedCapabilities ?? []
  const added = confirmed.filter((capability) => !current.includes(capability))
  if (!added.length) return saved
  return withOverrides(saved, { ...saved.overrides, capabilities: [...current, ...added] })
}
