import { getRegistryModelMeta } from '../model-registry'
import { type MessageUsage, ModelProviderEnum } from '../types'

const OPENROUTER_REGISTRY_KEY = ModelProviderEnum.OpenRouter

/**
 * Fallback cost estimation for messages whose provider did not report an exact
 * cost (OpenRouter reports `usage.cost` exactly via usage accounting; local
 * providers like Ollama and LM Studio are free and need no cost at all).
 *
 * Pricing comes from the models.dev registry (`costInput` / `costOutput`, USD
 * per 1M tokens). Cached input tokens are charged at the full input rate
 * because the registry has no separate cache price — the estimate may slightly
 * overstate the real cost. Reasoning tokens are already part of `outputTokens`
 * and are therefore billed at the output rate, matching how providers charge.
 *
 * Returns the cost in USD, or `undefined` when no pricing data is available.
 */
export function estimateMessageCost(
  provider: string | undefined,
  modelId: string | undefined,
  usage: MessageUsage | undefined
): number | undefined {
  if (!modelId || !usage) return undefined
  if (isLocalProvider(provider)) return undefined
  const inputTokens = usage.inputTokens
  const outputTokens = usage.outputTokens
  if (!Number.isFinite(inputTokens) && !Number.isFinite(outputTokens)) return undefined
  const meta =
    (provider ? getRegistryModelMeta(provider, modelId) : undefined) ??
    getRegistryModelMeta(OPENROUTER_REGISTRY_KEY, modelId)
  if (!meta) return undefined
  const { costInput = 0, costOutput = 0 } = meta
  const cached = Math.min(usage.cachedInputTokens ?? 0, inputTokens ?? 0)
  const plainInput = (inputTokens ?? 0) - cached
  const cost =
    (plainInput * costInput + (inputTokens ? cached * costInput : 0) + (outputTokens ?? 0) * costOutput) / 1_000_000
  return cost > 0 ? cost : undefined
}

/** Local runtime providers are free; they never get a cost chip. */
export function isLocalProvider(provider: string | undefined): boolean {
  return provider === ModelProviderEnum.Ollama || provider === ModelProviderEnum.LMStudio
}

/** Formats a USD amount for the UI: 4 decimals below $1, 2 otherwise. */
export function formatCostUsd(cost: number): string {
  if (cost < 1) return `$${cost.toFixed(4)}`
  return `$${cost.toFixed(2)}`
}
