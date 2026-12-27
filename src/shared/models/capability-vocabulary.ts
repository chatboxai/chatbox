/** Model capability names understood by this client, shared by settings, catalogs and provider adapters. */
export const MODEL_CAPABILITIES = ['vision', 'reasoning', 'tool_use', 'web_search'] as const

export type ModelCapability = (typeof MODEL_CAPABILITIES)[number]

export function isModelCapability(value: unknown): value is ModelCapability {
  return typeof value === 'string' && (MODEL_CAPABILITIES as readonly string[]).includes(value)
}

/**
 * Known capabilities from a reported list. Unknown names are dropped and the rest are kept;
 * a value that is not a list means the source did not report capabilities.
 */
export function normalizeModelCapabilities(value: unknown): ModelCapability[] | undefined {
  return Array.isArray(value) ? value.filter(isModelCapability) : undefined
}
