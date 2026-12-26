import { isUsingOAuth, mergeSharedOAuthProviderSettings } from './oauth'
import type { PlatformType } from './platform'
import { ModelProviderEnum, type Settings } from './types'

export const FEATURED_PROVIDER_IDS: readonly string[] = [
  ModelProviderEnum.OpenAI,
  ModelProviderEnum.Claude,
  ModelProviderEnum.Gemini,
  ModelProviderEnum.SiliconFlow,
  ModelProviderEnum.DeepSeek,
  ModelProviderEnum.XiaomiMiMo,
  ModelProviderEnum.MiniMax,
  ModelProviderEnum.GLM,
  ModelProviderEnum.OpenRouter,
  ModelProviderEnum.Ollama,
]

interface SettingsProvider {
  id: string
  isCustom?: boolean
}

/** Matches the providers available to the renderer's model picker. */
export function isSettingsProviderActivated(
  provider: SettingsProvider,
  settings: Pick<Settings, 'licenseKey' | 'providers'>,
  platform: PlatformType
): boolean {
  const config = mergeSharedOAuthProviderSettings(provider.id, settings.providers)
  if (provider.id === ModelProviderEnum.ChatboxAI && settings.licenseKey) return true
  if (
    !provider.isCustom &&
    (config?.apiKey ||
      isUsingOAuth(config ?? {}, platform) ||
      (provider.id === ModelProviderEnum.Bedrock && config?.accessKey && config?.secretKey))
  ) {
    return true
  }
  return Boolean(
    (provider.isCustom ||
      provider.id === ModelProviderEnum.Ollama ||
      provider.id === ModelProviderEnum.LMStudio ||
      provider.id === ModelProviderEnum.RapidMLX) &&
      config?.models?.length
  )
}

export function getVisibleSettingsProviders<T extends SettingsProvider>(
  providers: readonly T[],
  activatedProviderIds: ReadonlySet<string>
): T[] {
  const chatboxAI: T[] = []
  const activated: T[] = []
  const featured: T[] = []
  for (const provider of providers) {
    if (provider.id === ModelProviderEnum.ChatboxAI) chatboxAI.push(provider)
    else if (activatedProviderIds.has(provider.id) || provider.isCustom) activated.push(provider)
    else if (FEATURED_PROVIDER_IDS.includes(provider.id)) featured.push(provider)
  }
  return [...chatboxAI, ...activated, ...featured]
}
