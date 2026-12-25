import { type NativeWebSearchCredentialSources, resolveNativeWebSearchApiKey } from '@shared/services/native-web-search'
import platform from '@/platform'
import type { WebSearchProviderValue } from './constants'

export type WebSearchReadinessSettings = NativeWebSearchCredentialSources & {
  extension: { webSearch: { provider: WebSearchProviderValue; searxngBaseUrl?: string; serpapiApiKey?: string } }
  licenseKey?: string
}

export type WebSearchConfigurationIssue =
  | 'chatbox-ai-sign-in'
  | 'deepseek-api-key'
  | 'tavily-api-key'
  | 'bocha-api-key'
  | 'querit-api-key'
  | 'searxng-instance'
  | 'serpapi-api-key'
  | 'serpapi-platform'

export function getWebSearchConfigurationIssue(
  settings: WebSearchReadinessSettings,
  provider: WebSearchProviderValue = settings.extension.webSearch.provider
): WebSearchConfigurationIssue | null {
  switch (provider) {
    case 'build-in':
      return settings.licenseKey ? null : 'chatbox-ai-sign-in'
    case 'searxng':
      return settings.extension.webSearch.searxngBaseUrl?.trim() ? null : 'searxng-instance'
    case 'serpapi':
      if (platform.type !== 'desktop') return 'serpapi-platform'
      return settings.extension.webSearch.serpapiApiKey?.trim() ? null : 'serpapi-api-key'
    case 'bing':
      return null
    default:
      return resolveNativeWebSearchApiKey(settings, provider).trim() ? null : (`${provider}-api-key` as const)
  }
}
