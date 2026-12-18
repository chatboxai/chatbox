import { normalizeModelCapabilities } from '@shared/models/capability-vocabulary'
import { API_STYLE_BY_PROVIDER_TYPE, type CustomProviderApiType } from '@shared/providers/api-style'
import { buildImportedProviderSettingsUpdate } from '@shared/providers/import-provider-settings'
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

export type DirectoryImportTarget = Pick<CustomProviderBaseInfo, 'id'> & Pick<ProviderSettings, 'apiKey'>

export function findDirectoryProvider(
  customProviders: CustomProviderBaseInfo[] | undefined,
  siteId: string
): CustomProviderBaseInfo | undefined {
  return customProviders?.find((provider) => provider.directoryListingId === siteId)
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
        apiHost: endpoint.api_host,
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
    apiHost: primaryEndpoint?.api_host,
    apiPath: primaryEndpoint?.api_path ?? '',
    apiKey: target.apiKey ?? '',
    endpoints,
    models,
  }
}

export type DirectoryImportResult = { providerId: string; isUpdate: boolean; update: Partial<Settings> }

export function buildDirectoryImportUpdate(params: {
  site: DirectorySiteDetail
  settings: Pick<Settings, 'providers' | 'customProviders'>
  newProviderId: string
}): DirectoryImportResult {
  const { site, settings, newProviderId } = params
  const { providers, customProviders } = settings
  const existing = findDirectoryProvider(customProviders, site.id)
  const providerId = existing?.id ?? newProviderId
  const update = buildImportedProviderSettingsUpdate({
    importedConfig: buildDirectoryProviderConfig(site, { id: providerId, apiKey: providers?.[providerId]?.apiKey }),
    existingProvider: existing ? { ...existing, ...providers?.[providerId] } : null,
    providers,
    customProviders,
  })
  return { providerId, isUpdate: Boolean(existing), update }
}
