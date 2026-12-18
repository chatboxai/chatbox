import { normalizeModelCapabilities } from '@shared/models/capability-vocabulary'
import { API_STYLE_BY_PROVIDER_TYPE, type CustomProviderApiType } from '@shared/providers/api-style'
import { buildImportedProviderSettingsUpdate } from '@shared/providers/import-provider-settings'
import {
  normalizeClaudeHost,
  normalizeGeminiHost,
  normalizeOpenAIApiHostAndPath,
  normalizeOpenAIResponsesHostAndPath,
} from '@shared/utils/llm_utils'
import {
  type CustomProviderBaseInfo,
  ModelProviderType,
  type ProviderInfo,
  type ProviderModelInfo,
  type ProviderSettings,
  type Settings,
} from '@shared/types'
import type { DirectoryApiStyle, DirectoryModel, DirectorySiteDetail } from './schema'

const PROVIDER_TYPE_BY_DIRECTORY_STYLE: Record<DirectoryApiStyle, CustomProviderApiType> = {
  openai: ModelProviderType.OpenAI,
  'openai-responses': ModelProviderType.OpenAIResponses,
  claude: ModelProviderType.Claude,
  gemini: ModelProviderType.Gemini,
}

export function providerTypeOfDirectoryStyle(style: DirectoryApiStyle): CustomProviderApiType {
  return PROVIDER_TYPE_BY_DIRECTORY_STYLE[style]
}

function toProviderModel(model: DirectoryModel, apiType: ModelProviderType, primary: ModelProviderType) {
  const capabilities = normalizeModelCapabilities(model.capabilities ?? undefined)
  const info: ProviderModelInfo = {
    modelId: model.model_id,
    type: 'chat',
    ...(model.nickname ? { nickname: model.nickname } : {}),
    ...(capabilities ? { capabilities } : {}),
    ...(model.context_window && model.context_window > 0 ? { contextWindow: model.context_window } : {}),
    ...(model.max_output && model.max_output > 0 ? { maxOutput: model.max_output } : {}),
    ...(apiType !== primary ? { apiStyle: API_STYLE_BY_PROVIDER_TYPE[apiType] } : {}),
  }
  return info
}

const DIRECTORY_STYLE_BY_PROVIDER_TYPE: Partial<Record<ProviderInfo['type'], DirectoryApiStyle>> = {
  [ModelProviderType.OpenAI]: 'openai',
  [ModelProviderType.OpenAIResponses]: 'openai-responses',
  [ModelProviderType.Claude]: 'claude',
  [ModelProviderType.Gemini]: 'gemini',
}

type KeyHostSource = Pick<ProviderSettings, 'apiHost' | 'apiPath'> & { type?: ProviderInfo['type'] }

function keyHostSource(
  settings: Pick<Settings, 'providers' | 'customProviders'>,
  providerId: string | undefined
): KeyHostSource | undefined {
  if (!providerId) return undefined
  const provider = settings.providers?.[providerId]
  const type = settings.customProviders?.find((custom) => custom.id === providerId)?.type
  if (!provider && !type) return undefined
  return { apiHost: provider?.apiHost, apiPath: provider?.apiPath, type }
}

function singleSchemeApiHost(apiHost: string | undefined): string | undefined {
  if (!apiHost?.trim()) return undefined
  const absolute = absoluteApiHost(apiHost)
  const afterScheme = absolute.slice(absolute.indexOf('://') + 3)
  return afterScheme.includes('://') ? undefined : absolute
}

function apiHostOriginOf(provider: KeyHostSource | undefined): string | undefined {
  const withScheme = singleSchemeApiHost(provider?.apiHost)
  if (!withScheme) return undefined
  let origin: string
  try {
    origin = new URL(withScheme).origin.toLowerCase()
  } catch {
    return undefined
  }
  const ownStyle = provider?.type ? DIRECTORY_STYLE_BY_PROVIDER_TYPE[provider.type] : undefined
  if (ownStyle) {
    return requestOriginOf(ownStyle, withScheme, provider?.apiPath) === origin ? origin : undefined
  }
  const styles: DirectoryApiStyle[] = ['openai', 'openai-responses', 'claude', 'gemini']
  if (styles.some((style) => requestOriginOf(style, withScheme, provider?.apiPath) !== origin)) return undefined
  return origin
}

function requestOriginOf(
  style: DirectoryApiStyle,
  apiHost: string | undefined,
  apiPath: string | undefined
): string | undefined {
  const withScheme = singleSchemeApiHost(apiHost)
  if (!withScheme) return undefined
  let requestHost: string
  switch (style) {
    case 'openai':
      requestHost = normalizeOpenAIApiHostAndPath({ apiHost: withScheme, apiPath }).apiHost
      break
    case 'openai-responses':
      requestHost = normalizeOpenAIResponsesHostAndPath({ apiHost: withScheme, apiPath }).apiHost
      break
    case 'claude':
      requestHost = normalizeClaudeHost(withScheme).apiHost
      break
    case 'gemini':
      requestHost = normalizeGeminiHost(withScheme).apiHost
      break
  }
  try {
    return new URL(requestHost).origin.toLowerCase()
  } catch {
    return undefined
  }
}

export function directoryImportKeepsApiKey(
  site: Pick<DirectorySiteDetail, 'endpoints'>,
  keyHost: string | undefined
): boolean {
  if (!keyHost || site.endpoints.length === 0) return false
  return site.endpoints.every(
    (endpoint) => requestOriginOf(endpoint.api_style, endpoint.api_host, endpoint.api_path) === keyHost
  )
}

export function directoryImportKeepsKeyFor(
  site: Pick<DirectorySiteDetail, 'endpoints'>,
  provider: KeyHostSource | undefined
): boolean {
  return directoryImportKeepsApiKey(site, apiHostOriginOf(provider))
}

export type DirectoryImportTarget = Pick<CustomProviderBaseInfo, 'id'> & Pick<ProviderSettings, 'apiKey'>

export function findDirectoryProvider(
  customProviders: CustomProviderBaseInfo[] | undefined,
  siteId: string
): CustomProviderBaseInfo | undefined {
  return customProviders?.find((provider) => provider.directoryListingId === siteId)
}

function absoluteApiHost(apiHost: string): string {
  const trimmed = apiHost.trim()
  return /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
}

export function buildDirectoryProviderConfig(site: DirectorySiteDetail, target: DirectoryImportTarget): ProviderInfo {
  const primary = providerTypeOfDirectoryStyle(site.primary_api_style)
  const primaryEndpoint = site.endpoints.find((endpoint) => endpoint.api_style === site.primary_api_style)
  const ordered = [
    ...(primaryEndpoint ? [primaryEndpoint] : []),
    ...site.endpoints.filter((endpoint) => endpoint !== primaryEndpoint),
  ]
  const endpoints: NonNullable<ProviderSettings['endpoints']> = {}
  const models: ProviderModelInfo[] = []
  const seen = new Set<string>()
  for (const endpoint of ordered) {
    const apiType = providerTypeOfDirectoryStyle(endpoint.api_style)
    if (apiType !== primary && !endpoints[apiType]) {
      endpoints[apiType] = {
        apiHost: absoluteApiHost(endpoint.api_host),
        ...(endpoint.api_path ? { apiPath: endpoint.api_path } : {}),
      }
    }
    for (const model of endpoint.models) {
      if (seen.has(model.model_id)) continue
      seen.add(model.model_id)
      models.push(toProviderModel(model, apiType, primary))
    }
  }

  return {
    id: target.id,
    name: site.name,
    type: primary,
    isCustom: true,
    iconUrl: site.logo_url,
    urls: { website: site.website_url, apiKey: site.api_key_url, docs: site.docs_url },
    directoryListingId: site.id,
    apiHost: primaryEndpoint ? absoluteApiHost(primaryEndpoint.api_host) : undefined,
    apiPath: primaryEndpoint?.api_path ?? '',
    apiKey: target.apiKey ?? '',
    endpoints,
    models,
  }
}

export type DirectoryImportResult = { providerId: string; isUpdate: boolean; update: Partial<Settings> }

export type DirectoryImportMode = 'new' | 'replace'

export function buildDirectoryImportUpdate(params: {
  site: DirectorySiteDetail
  settings: Pick<Settings, 'providers' | 'customProviders'>
  newProviderId: string
  mode: DirectoryImportMode
  apiKeyFromProviderId?: string
}): DirectoryImportResult {
  const { site, settings, newProviderId, mode } = params
  const { providers, customProviders } = settings
  const existing = mode === 'replace' ? findDirectoryProvider(customProviders, site.id) : undefined
  const providerId = existing?.id ?? newProviderId
  const keySourceId = existing?.id ?? params.apiKeyFromProviderId ?? providerId
  const apiKey = directoryImportKeepsApiKey(site, apiHostOriginOf(keyHostSource(settings, keySourceId)))
    ? providers?.[keySourceId]?.apiKey
    : undefined
  const update = buildImportedProviderSettingsUpdate({
    importedConfig: buildDirectoryProviderConfig(site, { id: providerId, apiKey }),
    existingProvider: existing ? { ...existing, ...providers?.[providerId] } : null,
    providers,
    customProviders,
  })
  return { providerId, isUpdate: Boolean(existing), update }
}

export function buildDirectoryApplyToCustomProviderUpdate(params: {
  site: DirectorySiteDetail
  providerId: string
  settings: Pick<Settings, 'providers' | 'customProviders'>
}): Partial<Settings> {
  const { site, providerId, settings } = params
  const { providers, customProviders } = settings
  const existing = customProviders?.find((provider) => provider.id === providerId)
  const apiKey = directoryImportKeepsApiKey(site, apiHostOriginOf(keyHostSource(settings, providerId)))
    ? providers?.[providerId]?.apiKey
    : undefined
  return buildImportedProviderSettingsUpdate({
    importedConfig: buildDirectoryProviderConfig(site, { id: providerId, apiKey }),
    existingProvider: existing ? { ...existing, ...providers?.[providerId] } : null,
    providers,
    customProviders,
  })
}
