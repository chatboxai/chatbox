import { ChatboxAIAPIError } from '@shared/models/errors'
import { fetchNativeQueritPage, searchNativeWeb } from '@shared/services/native-web-search'
import type { SearchResult } from '@shared/types'
import WebSearch, { type ParseLinkResult } from './base'

export { QUERIT_CONTENTS_URL, QUERIT_SEARCH_URL } from '@shared/services/native-web-search'

function describeFetchError(error: unknown): string {
  const failure = error as { message?: unknown; status?: unknown; data?: { error_msg?: unknown; error?: unknown } }
  const parts = [typeof failure?.message === 'string' ? failure.message : String(error)]
  if (typeof failure?.status === 'number' && !parts[0].includes(String(failure.status))) {
    parts.push(`status ${failure.status}`)
  }
  const detail =
    typeof failure?.data?.error_msg === 'string' && failure.data.error_msg.trim()
      ? failure.data.error_msg.trim()
      : typeof failure?.data?.error === 'string' && failure.data.error.trim()
        ? failure.data.error.trim()
        : null
  if (detail && !parts[0].includes(detail)) parts.push(detail)
  return parts.join(': ')
}

// Thin shell over the shared Querit implementation (native-web-search.ts),
// plugging the renderer's fetch (CapacitorHttp on mobile for CORS bypass) into it.
export class QueritSearch extends WebSearch {
  private apiKey: string
  private maxResults: number
  private timeRange: string | null

  override supportsParseLink = true

  constructor(apiKey: string, maxResults: number = 5, timeRange: string | null = null) {
    super()
    this.apiKey = apiKey
    this.maxResults = maxResults
    this.timeRange = timeRange
  }

  async search(query: string, signal?: AbortSignal): Promise<SearchResult> {
    try {
      const items = await searchNativeWeb(query, {
        provider: 'querit',
        apiKey: this.apiKey,
        maxResults: this.maxResults,
        queritTimeRange: this.timeRange,
        signal,
        fetchFn: this.fetchCompat,
      })
      return { items }
    } catch (error) {
      console.error('Querit search error:', error)
      throw error
    }
  }

  async parseLink(url: string, signal?: AbortSignal): Promise<ParseLinkResult> {
    try {
      return await fetchNativeQueritPage(url, {
        apiKey: this.apiKey,
        signal,
        fetchFn: this.fetchCompat,
      })
    } catch (error) {
      if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) throw error
      const technical = `Querit could not read ${url}: ${describeFetchError(error)}`
      throw ChatboxAIAPIError.fromCodeName(technical, 'parse_link_failed') ?? new Error(technical)
    }
  }
}
