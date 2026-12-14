import { type CompactionBudget, getCompactionBudget } from '@chatbox/core/application/token-estimation/math'
import type { SessionSettings, Settings } from '@shared/types'
import { resolveModelContextWindowSync } from '../model-registry'
import { getEffectiveContextWindow, getEffectiveMaxOutputTokens } from './context-pressure'

export function resolveCompactionBudget(
  providerId: string | undefined,
  modelId: string,
  settings?: Partial<Pick<Settings, 'compactionThreshold'>>,
  providedContextWindow?: number,
  maxOutputTokens?: number
): CompactionBudget | null {
  const contextWindow = resolveModelContextWindowSync({ providerId, modelId, contextWindow: providedContextWindow })
  return getCompactionBudget(contextWindow, { compactionThreshold: settings?.compactionThreshold, maxOutputTokens })
}

/** Budget of the model the session's requests use. */
export function resolveSessionCompactionBudget(
  sessionSettings: SessionSettings,
  globalSettings: Settings
): CompactionBudget | null {
  const { provider: providerId, modelId } = sessionSettings
  if (!providerId || !modelId) return null
  return resolveCompactionBudget(
    providerId,
    modelId,
    { compactionThreshold: globalSettings.compactionThreshold },
    getEffectiveContextWindow(globalSettings, providerId, modelId),
    getEffectiveMaxOutputTokens(globalSettings, providerId, modelId, sessionSettings.maxTokens)
  )
}
