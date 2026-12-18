import type { ProviderModelInfo, ProviderSettings } from '@shared/types'
import type { DirectorySite } from './schema'

const DEFAULT_API_HOST_PATHS = new Set(['/v1', '/v1beta', '/v1/chat/completions', '/v1/messages', '/v1/responses'])

export interface CustomProviderDirectoryFillState {
  apiHost?: string
  apiPath?: string
  models?: ProviderModelInfo[]
  endpoints?: ProviderSettings['endpoints']
  site: Pick<DirectorySite, 'endpoints'>
}

function normalizePath(path: string): string {
  const collapsed = path.replace(/\/{2,}/g, '/')
  return collapsed === '/' ? '' : collapsed.replace(/\/+$/, '')
}

function apiHostPathOf(apiHost: string | undefined): string {
  const trimmed = apiHost?.trim()
  if (!trimmed) return ''
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
    return normalizePath(url.pathname)
  } catch {
    return ''
  }
}

function apiPathOf(apiPath: string | undefined): string {
  const trimmed = apiPath?.trim()
  if (!trimmed) return ''
  return normalizePath(trimmed.startsWith('/') ? trimmed : `/${trimmed}`)
}

function hostOriginOf(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  if (!trimmed) return undefined
  try {
    return new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`).origin.toLowerCase()
  } catch {
    return undefined
  }
}

function endpointPathOf(endpoint: Pick<DirectorySite['endpoints'][number], 'api_host' | 'api_path'>): string {
  return apiPathOf(endpoint.api_path) || apiHostPathOf(endpoint.api_host)
}

export function isCustomProviderBlankForDirectoryFill({
  apiHost,
  apiPath,
  models,
  endpoints,
  site,
}: CustomProviderDirectoryFillState): boolean {
  if (models && models.length > 0) return false
  if (apiPathOf(apiPath)) return false
  const hasEndpointConfig = Object.values(endpoints ?? {}).some((endpoint) =>
    Boolean(endpoint?.apiHost?.trim() || endpoint?.apiPath?.trim())
  )
  if (hasEndpointConfig) return false
  const hostPath = apiHostPathOf(apiHost)
  if (!hostPath || DEFAULT_API_HOST_PATHS.has(hostPath)) return true
  const hostOrigin = hostOriginOf(apiHost)
  return site.endpoints.some((endpoint) => {
    if (hostOriginOf(endpoint.api_host) !== hostOrigin) return false
    const endpointPath = endpointPathOf(endpoint)
    return endpointPath !== '' && endpointPath === hostPath
  })
}
