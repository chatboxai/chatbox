import { SERPAPI_SEARCH_URL } from '@shared/services/serpapi-endpoint'
import type { SearchResult } from '@shared/types'
import { FetchError } from 'ofetch'
import platform from '@/platform'
import WebSearch from './base'

const MAX_RESULTS = 10

type SerpApiResponse = {
  error?: unknown
  search_metadata?: { status?: string }
  organic_results?: unknown
  news_results?: unknown
}

function appendResult(items: SearchResult['items'], result: unknown) {
  if (!result || typeof result !== 'object' || !('title' in result) || !('link' in result)) return
  if (typeof result.title !== 'string' || typeof result.link !== 'string') return
  const title = result.title.trim()
  const link = result.link.trim()
  if (!title || !/^https?:\/\//i.test(link)) return
  items.push({ title, link, snippet: 'snippet' in result && typeof result.snippet === 'string' ? result.snippet : '' })
}

export function normalizeSerpApiEngine(engine?: string): string {
  return engine?.trim() || 'google'
}

export class SerpApiSearch extends WebSearch {
  readonly #apiKey: string
  private readonly engine: string

  constructor(apiKey: string, engine?: string) {
    super()
    this.#apiKey = apiKey.trim()
    this.engine = normalizeSerpApiEngine(engine)
  }

  async search(query: string, signal?: AbortSignal): Promise<SearchResult> {
    // Browser requests are blocked by CORS, and the native mobile bridge can log request arguments.
    if (platform.type !== 'desktop') throw new Error('SerpApi is available in the desktop app.')

    let response: SerpApiResponse | null
    try {
      response = await this.fetch(SERPAPI_SEARCH_URL, {
        method: 'GET',
        query: { engine: this.engine, q: query, num: MAX_RESULTS, source: 'chatbox', api_key: this.#apiKey },
        responseType: 'json',
        redirect: 'error',
        retry: 0,
        signal,
      })
    } catch (error) {
      // Fetch errors can embed the request URL or an upstream body that echoes it.
      // Never forward the original error, even as a cause or an abort reason.
      if (signal?.aborted) throw new DOMException('SerpApi search was canceled.', 'AbortError')
      if (error instanceof FetchError && error.status === 401)
        throw new Error('SerpApi rejected the API key (HTTP 401).')
      if (error instanceof FetchError && error.status === 429) throw new Error('SerpApi rate limit reached (HTTP 429).')
      throw new Error('SerpApi search request failed.')
    }

    const status = response?.search_metadata?.status
    // SerpApi may include an `error` message on a successful search with no results.
    if (
      !response ||
      typeof response !== 'object' ||
      status === 'Error' ||
      (response.error != null && status !== 'Success')
    ) {
      throw new Error('SerpApi returned a search error.')
    }

    const items: SearchResult['items'] = []
    const results = response.organic_results ?? (this.engine === 'google_news' ? response.news_results : undefined)
    if (Array.isArray(results)) {
      for (const result of results) {
        if (this.engine === 'google_news' && Array.isArray(result?.stories)) {
          for (const story of result.stories) {
            appendResult(items, story)
            if (items.length === MAX_RESULTS) return { items }
          }
        } else {
          appendResult(items, result)
          if (items.length === MAX_RESULTS) break
        }
      }
    }
    return { items }
  }
}
