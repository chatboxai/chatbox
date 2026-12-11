import { resolveProviderModelInfo } from '@shared/providers/model-config'
import type { Settings } from '@shared/types'
import { getRuntimeContextWindowSync } from './runtime-context'

function resolveConfiguredModel(
  settings: Pick<Settings, 'providers'>,
  providerId: string | undefined,
  modelId: string | undefined
) {
  if (!providerId || !modelId) return undefined
  const savedModel = settings.providers?.[providerId]?.models?.find((model) => model.modelId === modelId)
  return resolveProviderModelInfo(savedModel ?? { modelId }, providerId)
}

/** A model's context window as getModel() resolves it: saved facts, built-in defaults, then the provider catalog. */
export function getConfiguredContextWindow(
  settings: Pick<Settings, 'providers'>,
  providerId: string | undefined,
  modelId: string | undefined
): number | undefined {
  return resolveConfiguredModel(settings, providerId, modelId)?.contextWindow
}

/** The reply limit a request runs with: the session's max tokens, else the model's max output. */
export function getEffectiveMaxOutputTokens(
  settings: Pick<Settings, 'providers'>,
  providerId: string | undefined,
  modelId: string | undefined,
  sessionMaxTokens: number | undefined
): number | undefined {
  return sessionMaxTokens ?? resolveConfiguredModel(settings, providerId, modelId)?.maxOutput
}

/** The configured window, capped by the context the service currently runs the model with. */
export function getEffectiveContextWindow(
  settings: Pick<Settings, 'providers'>,
  providerId: string | undefined,
  modelId: string | undefined
): number | undefined {
  const configured = getConfiguredContextWindow(settings, providerId, modelId)
  const runtime = providerId && modelId ? getRuntimeContextWindowSync(providerId, modelId) : undefined
  if (runtime === undefined) return configured
  return configured === undefined ? runtime : Math.min(configured, runtime)
}
