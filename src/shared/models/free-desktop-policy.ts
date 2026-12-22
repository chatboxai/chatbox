import { isFreeOpenRouterModelId } from './openrouter-free-policy'

export const FREE_DESKTOP_PROVIDER_IDS = ['openrouter', 'ollama', 'lm-studio'] as const
export const FREE_DESKTOP_DEFAULT_MODEL = { provider: 'openrouter', modelId: 'openrouter/free' } as const

export function isFreeDesktopProviderId(provider: unknown): boolean {
  return typeof provider === 'string' && (FREE_DESKTOP_PROVIDER_IDS as readonly string[]).includes(provider)
}

export function isAllowedDesktopModel(provider: unknown, modelId: unknown): boolean {
  if (typeof modelId !== 'string' || !modelId.trim()) return false
  if (provider === 'openrouter') return isFreeOpenRouterModelId(modelId)
  if (provider === 'ollama') return !/(?:[:_-]cloud)(?:$|[:_-])/i.test(modelId)
  return provider === 'lm-studio'
}

export function isLocalInferenceHost(host: string): boolean {
  try {
    const url = new URL(host)
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
      !url.username &&
      !url.password
    )
  } catch {
    return false
  }
}

/** Enforce the model boundary before creating a provider or enumerating its models. */
export function assertFreeDesktopProvider(
  provider: string,
  host: string,
  modelId?: string,
  useProxy?: boolean
): void {
  if (!isFreeDesktopProviderId(provider)) {
    throw new Error('Free AI Desktop: only OpenRouter, Ollama and LM Studio are enabled.')
  }
  if (modelId && !isAllowedDesktopModel(provider, modelId)) {
    throw new Error('Free AI Desktop: select a free OpenRouter model or a locally installed model.')
  }
  if (provider === 'openrouter' && host.replace(/\/$/, '') !== 'https://openrouter.ai/api/v1') {
    throw new Error('Free AI Desktop: OpenRouter must use its official API host.')
  }
  if (provider !== 'openrouter' && (!isLocalInferenceHost(host) || useProxy)) {
    throw new Error('Free AI Desktop: local models require a loopback server without a proxy.')
  }
}
