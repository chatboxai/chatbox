import { getProviderDefinition } from '../providers/registry'
import type { ProviderModelInfo, ToolUseScope } from '../types'
import { isDeepSeekWeakToolUse } from './utils/deepseek'

/**
 * Model facts shared by metadata displays and request-time capability checks. Capabilities the user set
 * replace reported facts and the provider's `resolve` rule; the provider's `enforce` rule applies last.
 * Tools apply only to chat models.
 */
export function resolveModelCapabilities(
  model: ProviderModelInfo,
  providerId = model.providerId
): NonNullable<ProviderModelInfo['capabilities']> {
  const userCapabilities = model.overrides?.capabilities
  const capabilities = (userCapabilities ?? model.capabilities ?? []).filter(
    (capability) => capability !== 'tool_use' || !model.type || model.type === 'chat'
  )
  const rules = providerId ? getProviderDefinition(providerId)?.modelCapabilities : undefined
  const resolved = userCapabilities === undefined && rules?.resolve ? rules.resolve(model, capabilities) : capabilities
  return rules?.enforce ? rules.enforce(model, resolved) : resolved
}

/** Image input is sent only to models with a known `vision` capability; selectors for image work use the same rule. */
export function supportsModelVision(model: ProviderModelInfo, providerId = model.providerId): boolean {
  return resolveModelCapabilities(model, providerId).includes('vision')
}

/**
 * Tool support is a model fact; scoped restrictions are application policy. DeepSeek's scoped restriction
 * is keyed by model ID because the same models are served by many providers, including custom ones.
 */
export function supportsModelToolUse(
  model: ProviderModelInfo,
  scope?: ToolUseScope,
  providerId = model.providerId
): boolean {
  return (
    resolveModelCapabilities(model, providerId).includes('tool_use') && !isDeepSeekWeakToolUse(model.modelId, scope)
  )
}
