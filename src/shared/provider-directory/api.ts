import { resolveChatboxAPIOrigin } from '../request/chatbox-api-origin'
import { type DirectoryList, DirectoryListSchema, type DirectorySiteDetail, DirectorySiteDetailSchema } from './schema'

export interface ProviderDirectoryRequestOptions {
  apiOrigin?: string
  fetchFn?: typeof fetch
  headers?: Record<string, string>
  signal?: RequestInit['signal']
}

async function getDirectoryJSON(path: string, options: ProviderDirectoryRequestOptions): Promise<unknown> {
  const fetchFn = options.fetchFn ?? fetch
  const response = await fetchFn(`${resolveChatboxAPIOrigin(options.apiOrigin)}${path}`, {
    method: 'GET',
    headers: options.headers,
    signal: options.signal,
  })
  if (!response.ok) {
    throw new Error(`Provider directory request failed with status ${response.status}`)
  }
  return await response.json()
}

export async function requestProviderDirectory(options: ProviderDirectoryRequestOptions = {}): Promise<DirectoryList> {
  return DirectoryListSchema.parse(await getDirectoryJSON('/api/provider_directory', options))
}

export async function requestProviderDirectorySite(
  siteId: string,
  options: ProviderDirectoryRequestOptions = {}
): Promise<DirectorySiteDetail> {
  return DirectorySiteDetailSchema.parse(
    await getDirectoryJSON(`/api/provider_directory/${encodeURIComponent(siteId)}`, options)
  )
}
