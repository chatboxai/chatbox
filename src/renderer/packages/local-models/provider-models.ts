import { mergeReportedModels } from '@shared/providers/model-config'
import type { ProviderModelInfo } from '@shared/types'
import type { LocalServiceModel } from './client'

/** Saved provider models refreshed with the service's reported facts; names, order and unavailable entries stay. */
export function mergeServiceModels(
  existing: readonly ProviderModelInfo[] | undefined,
  discovered: readonly LocalServiceModel[]
): ProviderModelInfo[] {
  return mergeReportedModels(
    existing,
    discovered.map((model) => ({
      modelId: model.modelId,
      type: model.kind === 'embedding' ? 'embedding' : 'chat',
      ...(model.capabilities !== undefined ? { capabilities: model.capabilities } : {}),
      ...(model.contextWindow !== undefined ? { contextWindow: model.contextWindow } : {}),
    }))
  )
}

/** True when merging would change the saved list, so callers can skip no-op settings writes. */
export function serviceModelsChanged(
  existing: readonly ProviderModelInfo[] | undefined,
  discovered: readonly LocalServiceModel[]
): boolean {
  const merged = mergeServiceModels(existing, discovered)
  if (merged.length !== (existing?.length ?? 0)) return true
  return merged.some((model, index) => {
    const previous = existing?.[index]
    return (
      model.type !== previous?.type ||
      model.contextWindow !== previous?.contextWindow ||
      JSON.stringify(model.capabilities) !== JSON.stringify(previous?.capabilities)
    )
  })
}
