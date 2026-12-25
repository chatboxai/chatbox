import { resolveChatboxAPIOrigin } from '../request/chatbox-api-origin'
import type { AbortSignalLike } from '../types/adapters'
import { ModelProviderEnum } from '../types/provider'

type NativeFetchInit = NonNullable<Parameters<typeof fetch>[1]>
type NativeFetch = (input: string, init?: NativeFetchInit) => Promise<Response>

/**
 * Native-safe web search for the RN mobile shell.
 *
 * Uses JSON HTTP APIs only (no DOMParser/HTML scraping), so it runs on React
 * Native `fetch`. Tavily is the first provider; `apiHost` is injectable so the
 * Android emulator can verify against a local mock without credentials.
 */

export interface NativeWebSearchResultItem {
  title: string
  link: string
  snippet: string
}

/** Same provider set the renderer's Web Search settings expose. */
export type NativeWebSearchProvider =
  | 'build-in'
  | 'bing'
  | 'deepseek'
  | 'tavily'
  | 'bocha'
  | 'ateve'
  | 'querit'
  | 'searxng'

export const nativeWebSearchProviderOptions: Array<{ id: NativeWebSearchProvider; label: string }> = [
  { id: 'build-in', label: 'Chatbox AI' },
  { id: 'bing', label: 'Bing Search' },
  { id: 'deepseek', label: 'DeepSeek' },
  { id: 'tavily', label: 'Tavily' },
  { id: 'bocha', label: 'BoCha' },
  { id: 'ateve', label: 'Ateve' },
  { id: 'querit', label: 'Querit' },
  { id: 'searxng', label: 'SearXNG' },
]

export interface NativeWebSearchSettings {
  enabled?: boolean
  provider: NativeWebSearchProvider
  apiKey: string
  apiHost: string
}

// Web parity (defaults.ts extension.webSearch.provider): the Chatbox search API
// is the default. Bare Bing scraping is unreliable from native HTTP clients --
// without a real browser UA/cookies Bing serves a JS shell with zero results.
export const defaultNativeWebSearchSettings: NativeWebSearchSettings = {
  provider: 'build-in',
  apiKey: '',
  apiHost: '',
}

export function normalizeNativeWebSearchSettings(
  settings: Partial<NativeWebSearchSettings> | undefined
): NativeWebSearchSettings {
  const provider = nativeWebSearchProviderOptions.some((option) => option.id === settings?.provider)
    ? (settings?.provider as NativeWebSearchProvider)
    : defaultNativeWebSearchSettings.provider
  return {
    enabled: settings?.enabled,
    provider,
    apiKey: settings?.apiKey ?? '',
    apiHost: settings?.apiHost ?? '',
  }
}

export interface NativeWebSearchOptions {
  provider?: NativeWebSearchProvider
  apiKey?: string
  apiHost?: string
  /** Chatbox license key, used by the `build-in` provider. */
  licenseKey?: string
  /** Chatbox API origin override for the `build-in` provider. */
  chatboxApiOrigin?: string
  signal?: AbortSignalLike
  fetchFn?: NativeFetch
  maxResults?: number
  /** Querit-only knobs (renderer settings webSearch.queritMaxResults / queritTimeRange). */
  queritTimeRange?: string | null
  /**
   * Extra headers merged into the request. The renderer's `build-in` provider injects the
   * Chatbox platform headers (CHATBOX-PLATFORM/VERSION/...) so the shared call matches the
   * old `webBrowsing` remote request.
   */
  headers?: Record<string, string>
}

const TAVILY_DEFAULT_HOST = 'https://api.tavily.com'
const DEFAULT_MAX_RESULTS = 8
/** DeepSeek search accepts queries of at most 128 characters. */
const DEEPSEEK_MAX_QUERY_LENGTH = 128
/** DeepSeek fetch accepts URLs of at most 8192 characters. */
const DEEPSEEK_MAX_FETCH_URL_LENGTH = 8192

interface TavilyResponseItem {
  title?: string
  url?: string
  content?: string
}

/** The parts of the settings that hold the API keys of key-authenticated search providers. */
export interface NativeWebSearchCredentialSources {
  extension: { webSearch: { tavilyApiKey?: string; bochaApiKey?: string; ateveApiKey?: string; queritApiKey?: string } }
  providers?: Readonly<Record<string, { apiKey?: string } | undefined>>
}

/**
 * Resolves the API key a search provider authenticates with. DeepSeek search
 * shares the DeepSeek model provider key; the other providers keep their own
 * key in the web search settings.
 */
export function resolveNativeWebSearchApiKey(
  sources: NativeWebSearchCredentialSources,
  provider: NativeWebSearchProvider
): string {
  switch (provider) {
    case 'deepseek':
      return sources.providers?.[ModelProviderEnum.DeepSeek]?.apiKey ?? ''
    case 'tavily':
      return sources.extension.webSearch.tavilyApiKey ?? ''
    case 'bocha':
      return sources.extension.webSearch.bochaApiKey ?? ''
    case 'ateve':
      return sources.extension.webSearch.ateveApiKey ?? ''
    case 'querit':
      return sources.extension.webSearch.queritApiKey ?? ''
    default:
      return ''
  }
}

export function getNativeWebSearchProviderLabel(provider: NativeWebSearchProvider): string {
  return nativeWebSearchProviderOptions.find((option) => option.id === provider)?.label ?? provider
}

export function hasNativeWebSearchConfiguration(
  settings: Pick<NativeWebSearchSettings, 'provider' | 'apiKey'> & Partial<Pick<NativeWebSearchSettings, 'apiHost'>>,
  licenseKey?: string
): boolean {
  if (
    settings.provider === 'deepseek' ||
    settings.provider === 'tavily' ||
    settings.provider === 'bocha' ||
    settings.provider === 'ateve' ||
    settings.provider === 'querit'
  ) {
    return Boolean(settings.apiKey.trim())
  }
  if (settings.provider === 'build-in') return Boolean(licenseKey?.trim())
  if (settings.provider === 'searxng') return Boolean(settings.apiHost?.trim())
  return true // bing needs no credentials
}

export async function searchNativeWeb(
  query: string,
  options: NativeWebSearchOptions
): Promise<NativeWebSearchResultItem[]> {
  const provider = options.provider ?? 'tavily'
  if (provider === 'deepseek') return searchNativeDeepSeek(query, options)
  if (provider === 'bing') return searchNativeBing(query, options)
  if (provider === 'build-in') return searchNativeChatbox(query, options)
  if (provider === 'bocha') return searchNativeBocha(query, options)
  if (provider === 'ateve') return searchNativeAteve(query, options)
  if (provider === 'querit') return searchNativeQuerit(query, options)
  if (provider === 'searxng') return searchNativeSearxng(query, options)
  return searchNativeTavily(query, options)
}

interface SearxngResponseItem {
  title?: unknown
  url?: unknown
  content?: unknown
  snippet?: unknown
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

async function searchNativeSearxng(
  query: string,
  options: NativeWebSearchOptions
): Promise<NativeWebSearchResultItem[]> {
  const fetchFn = options.fetchFn ?? fetch
  const host = (options.apiHost?.trim() ?? '').replace(/\/+$/, '')
  if (!host) throw new Error('SearXNG instance URL is required')

  const response = await fetchFn(`${host}/search?q=${encodeURIComponent(query)}&format=json`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: options.signal as NativeFetchInit['signal'],
  } as NativeFetchInit)
  if (!response.ok) throw new Error(`SearXNG search failed with status ${response.status}`)

  const payload = (await response.json()) as { results?: unknown }
  if (!Array.isArray(payload.results)) throw new Error('SearXNG returned an invalid JSON search response')
  return payload.results
    .filter((item): item is SearxngResponseItem => typeof item === 'object' && item !== null)
    .map((item) => {
      const title = nonEmptyString(item.title)
      const link = nonEmptyString(item.url)
      if (!title || !link) return null
      return {
        title,
        link,
        snippet: nonEmptyString(item.content) ?? nonEmptyString(item.snippet) ?? '',
      }
    })
    .filter((item): item is NativeWebSearchResultItem => item !== null)
}

// BoCha and Querit are plain JSON APIs, shared verbatim with the renderer
// provider shells (packages/web-search/bocha.ts, querit.ts).

interface BochaResponse {
  code?: number | string
  msg?: string | null
  message?: string | null
  data?: { webPages?: { value?: Array<{ name: string; url: string; summary?: string; snippet?: string }> } }
  webPages?: { value?: Array<{ name: string; url: string; summary?: string; snippet?: string }> }
}

const BOCHA_ENDPOINTS = ['https://api.bocha.cn/v1/web-search', 'https://api.bochaai.com/v1/web-search']

async function searchNativeBocha(query: string, options: NativeWebSearchOptions): Promise<NativeWebSearchResultItem[]> {
  const fetchFn = options.fetchFn ?? fetch
  let payload: BochaResponse | undefined
  let lastError: unknown

  for (const endpoint of BOCHA_ENDPOINTS) {
    try {
      const response = await fetchFn(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${options.apiKey ?? ''}`,
        },
        body: JSON.stringify({ query, freshness: 'noLimit', summary: true, count: 10 }),
        signal: options.signal as NativeFetchInit['signal'],
      } as NativeFetchInit)
      if (!response.ok) {
        lastError = new Error(`BoCha API error: ${response.status}`)
        continue
      }
      const res = (await response.json()) as BochaResponse
      const responseCode = Number(res.code)
      if (!Number.isNaN(responseCode) && responseCode !== 200) {
        lastError = new Error(res.msg || res.message || `BoCha API error: ${res.code}`)
        continue
      }
      if ((res.code ?? null) !== null && Number.isNaN(responseCode)) {
        lastError = new Error(res.msg || res.message || `BoCha API error: ${res.code}`)
        continue
      }
      const results = res.data?.webPages?.value ?? res.webPages?.value
      if (!Array.isArray(results)) {
        lastError = new Error('BoCha API malformed payload: webPages.value is not an array')
        continue
      }
      payload = res
      break
    } catch (error) {
      lastError = error
    }
  }

  if (!payload) {
    throw lastError || new Error('BoCha API request failed on all endpoints')
  }

  const results = payload.data?.webPages?.value || payload.webPages?.value || []
  return results.map((result) => ({
    title: result.name,
    link: result.url,
    snippet: result.summary || result.snippet || '',
  }))
}

export const QUERIT_SEARCH_URL = 'https://api.querit.ai/v1/search'

async function searchNativeQuerit(
  query: string,
  options: NativeWebSearchOptions
): Promise<NativeWebSearchResultItem[]> {
  const fetchFn = options.fetchFn ?? fetch
  const timeRange = options.queritTimeRange === 'none' ? null : (options.queritTimeRange ?? null)
  const body: { query: string; count: number; filters?: { timeRange: { date: string } } } = {
    query,
    count: options.maxResults ?? 5,
  }
  if (timeRange) {
    body.filters = { timeRange: { date: timeRange } }
  }

  const response = await fetchFn(QUERIT_SEARCH_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${options.apiKey ?? ''}`,
    },
    body: JSON.stringify(body),
    signal: options.signal as NativeFetchInit['signal'],
  } as NativeFetchInit)
  if (!response.ok) {
    throw new Error(`Querit search failed with status ${response.status}`)
  }
  const payload = (await response.json()) as {
    error_code?: number
    error?: unknown
    results?: { result?: Array<{ title: string; url: string; snippet: string }> }
  }
  if (payload.error_code !== 200) {
    // Keep the renderer's diagnostic: an HTTP 200 with a business error_code
    // (e.g. invalid/expired key) otherwise yields zero results with no trace.
    console.error('Querit search API error:', payload.error_code, payload.error)
    return []
  }
  if (!payload.results?.result || !Array.isArray(payload.results.result)) {
    return []
  }
  return payload.results.result.map((result) => ({
    title: result.title,
    link: result.url,
    snippet: result.snippet,
  }))
}

async function searchNativeTavily(
  query: string,
  options: NativeWebSearchOptions
): Promise<NativeWebSearchResultItem[]> {
  const fetchFn = options.fetchFn ?? fetch
  const host = (options.apiHost?.trim() || TAVILY_DEFAULT_HOST).replace(/\/+$/, '')
  // Cap is opt-in: the renderer Tavily provider passes no maxResults, preserving the
  // pre-extraction behavior of returning every result Tavily sent (its own server-side
  // default). Native callers can pass maxResults to bound both request and response.
  const maxResults = options.maxResults

  const body: {
    query: string
    search_depth: string
    include_domains: string[]
    exclude_domains: string[]
    max_results?: number
  } = {
    query,
    search_depth: 'basic',
    include_domains: [],
    exclude_domains: [],
  }
  if (maxResults !== undefined) {
    body.max_results = maxResults
  }

  const response = await fetchFn(`${host}/search`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${options.apiKey ?? ''}`,
    },
    body: JSON.stringify(body),
    signal: options.signal as NativeFetchInit['signal'],
  } as NativeFetchInit)
  if (!response.ok) {
    throw new Error(`Web search failed with status ${response.status}`)
  }

  const payload = (await response.json()) as { results?: TavilyResponseItem[] }
  const results = Array.isArray(payload.results) ? payload.results : []
  // No link filtering: matches the old renderer Tavily provider, which returned every
  // result Tavily sent (link-less items included) for the model to use.
  const items = results.map((item) => ({
    title: item.title ?? '',
    link: item.url ?? '',
    snippet: item.content ?? '',
  }))
  return maxResults !== undefined ? items.slice(0, maxResults) : items
}

/**
 * Chatbox build-in search — single implementation behind the renderer's `build-in`
 * provider (which injects an afetch `fetchFn` for retry + Chatbox error parsing, plus the
 * Chatbox platform `headers`) and the native shell. `POST /api/tool/web-search`, license
 * key as Authorization. Replaces the old `webBrowsing` remote fork.
 */
async function searchNativeChatbox(
  query: string,
  options: NativeWebSearchOptions
): Promise<NativeWebSearchResultItem[]> {
  const fetchFn = options.fetchFn ?? fetch
  const origin = resolveChatboxAPIOrigin(options.chatboxApiOrigin)

  const response = await fetchFn(`${origin}/api/tool/web-search`, {
    method: 'POST',
    headers: {
      Authorization: options.licenseKey ?? '',
      'Content-Type': 'application/json',
      ...options.headers,
    },
    body: JSON.stringify({ query }),
    signal: options.signal as NativeFetchInit['signal'],
  } as NativeFetchInit)
  const payload = (await response.json().catch(() => null)) as {
    error?: unknown
    data?: { links?: Array<{ title?: string; url?: string; content?: string }> }
  } | null
  if (!response.ok) {
    // afetch (renderer) throws its parsed Chatbox error before we get here; this path
    // gives the native plain-fetch caller a meaningful message instead of a bare status.
    const message =
      payload && typeof payload.error === 'string' ? payload.error : `Web search failed with status ${response.status}`
    throw new Error(message)
  }
  // No client-side cap or link filtering: matches the old `webBrowsing` remote call, which
  // returned every link the Chatbox backend sent (already a bounded ~10 Serper organic
  // results + PeopleAlsoAsk set), so trimming here would only drop the tail.
  const links = payload?.data?.links ?? []
  return links.map((link) => ({
    title: link.title ?? '',
    link: link.url ?? '',
    snippet: link.content ?? '',
  }))
}

/**
 * Bing SERP search — the renderer's BingSearch port. React Native has no
 * DOMParser, so the `li.b_algo` items are extracted with tolerant regexes.
 */
async function searchNativeBing(query: string, options: NativeWebSearchOptions): Promise<NativeWebSearchResultItem[]> {
  const fetchFn = options.fetchFn ?? fetch
  const maxResults = options.maxResults ?? DEFAULT_MAX_RESULTS
  const response = await fetchFn(`https://www.bing.com/search?q=${encodeURIComponent(query)}`, {
    method: 'GET',
    headers: {
      // Bing serves an empty JS shell to non-browser clients (okhttp/CFNetwork),
      // so present a desktop browser. Results are still best-effort.
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    signal: options.signal as NativeFetchInit['signal'],
  } as NativeFetchInit)
  if (!response.ok) {
    throw new Error(`Web search failed with status ${response.status}`)
  }
  const html = await response.text()
  return extractBingResults(html).slice(0, maxResults)
}

export function extractBingResults(html: string): NativeWebSearchResultItem[] {
  const items: NativeWebSearchResultItem[] = []
  const liPattern = /<li class="b_algo[^"]*"[\s\S]*?(?=<li class="b_algo|<\/ol>|$)/g
  for (const block of html.match(liPattern) ?? []) {
    const anchor = /<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block)
    if (!anchor) continue
    const link = decodeHtmlEntities(anchor[1])
    const title = decodeHtmlEntities(stripTags(anchor[2])).trim()
    if (!link || !title) continue
    const snippetMatch =
      /<p class="b_lineclamp[^"]*"[^>]*>([\s\S]*?)<\/p>/.exec(block) ??
      /<div class="b_caption"[^>]*>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/.exec(block)
    const snippet = snippetMatch ? decodeHtmlEntities(stripTags(snippetMatch[1])).trim() : ''
    items.push({ title, link, snippet })
  }
  return items
}

function stripTags(value: string): string {
  return value.replace(/<[^>]*>/g, '')
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
}

export function formatNativeWebSearchContext(query: string, items: NativeWebSearchResultItem[]): string {
  if (items.length === 0) return ''
  const entries = items
    .map((item, index) => `${index + 1}. ${item.title}\n${item.link}\n${item.snippet}`.trim())
    .join('\n\n')
  return [
    '<WEB_SEARCH_RESULTS>',
    `The following are web search results for the query: ${query}`,
    'Use them to ground your answer and cite sources by their URLs when relevant.',
    '',
    entries,
    '</WEB_SEARCH_RESULTS>',
  ].join('\n')
}

async function searchNativeDeepSeek(
  query: string,
  options: NativeWebSearchOptions
): Promise<NativeWebSearchResultItem[]> {
  const normalizedQuery = Array.from(query.trim()).slice(0, DEEPSEEK_MAX_QUERY_LENGTH).join('')
  if (!normalizedQuery) throw new Error('DeepSeek search query is empty')
  const apiKey = options.apiKey?.trim()
  if (!apiKey) throw new Error('DeepSeek API key is required')
  const response = await (options.fetchFn ?? fetch)('https://api.deepseek.com/v1/tools/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ query: normalizedQuery, count: options.maxResults ?? DEFAULT_MAX_RESULTS }),
    signal: options.signal as NativeFetchInit['signal'],
  })
  const payload = (await response.json().catch(() => null)) as {
    results?: unknown
    error?: { message?: unknown }
  } | null
  if (!response.ok) {
    const detail = nonEmptyString(payload?.error?.message)
    throw new Error(`DeepSeek search failed with status ${response.status}${detail ? `: ${detail}` : ''}`)
  }
  if (!Array.isArray(payload?.results)) throw new Error('DeepSeek returned an invalid search response')
  return payload.results.flatMap((item: unknown) => {
    if (!item || typeof item !== 'object') return []
    const result = item as Record<string, unknown>
    const title = nonEmptyString(result.title)
    const link = nonEmptyString(result.url)
    return title && link
      ? [{ title, link, snippet: nonEmptyString(result.summary) ?? nonEmptyString(result.snippet) ?? '' }]
      : []
  })
}

export interface NativeWebPage {
  url: string
  title: string
  content: string
}

/**
 * Reads one web page as Markdown through the DeepSeek Fetch API. The URL must be an HTTP(S) URL with a host,
 * without a username or password, and at most 8192 characters long. An untitled page is labeled by its hostname.
 */
export async function fetchNativeDeepSeekPage(
  url: string,
  options: Pick<NativeWebSearchOptions, 'apiKey' | 'signal' | 'fetchFn'>
): Promise<NativeWebPage> {
  const target = url.trim()
  let parsed: URL | null = null
  try {
    parsed = new URL(target)
  } catch {}
  if (
    !parsed ||
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password ||
    target.length > DEEPSEEK_MAX_FETCH_URL_LENGTH
  ) {
    throw new Error(
      `DeepSeek fetch only accepts HTTP or HTTPS URLs with a host, without a username or password, and at most ${DEEPSEEK_MAX_FETCH_URL_LENGTH} characters long`
    )
  }
  const apiKey = options.apiKey?.trim()
  if (!apiKey) throw new Error('DeepSeek API key is required')
  const response = await (options.fetchFn ?? fetch)('https://api.deepseek.com/v1/tools/fetch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ url: target }),
    signal: options.signal as NativeFetchInit['signal'],
  })
  const payload = (await response.json().catch(() => null)) as {
    title?: unknown
    content?: unknown
    error?: { message?: unknown }
  } | null
  const detail = nonEmptyString(payload?.error?.message)
  if (!response.ok) {
    throw new Error(`DeepSeek fetch failed with status ${response.status}${detail ? `: ${detail}` : ''}`)
  }
  if (payload?.error) throw new Error(`DeepSeek fetch failed${detail ? `: ${detail}` : ''}`)
  if (typeof payload?.content !== 'string') throw new Error('DeepSeek returned an invalid fetch response')
  return { url: target, title: nonEmptyString(payload.title) ?? parsed.hostname, content: payload.content }
}

export class AteveHttpError extends Error {
  constructor(readonly status: number) {
    super(`Ateve search failed with status ${status}`)
  }
}

export const ATEVE_MCP_URL = 'https://mcp.ateve.ai/mcp?client=chatbox'

function isSafeAteveUrl(rawUrl: unknown, apiKey?: string): rawUrl is string {
  if (
    typeof rawUrl !== 'string' ||
    !/^https?:\/\/[^/\s]/i.test(rawUrl) ||
    /[\s\\]/.test(rawUrl) ||
    (apiKey && rawUrl.includes(apiKey))
  ) {
    return false
  }
  try {
    const url = new URL(rawUrl)
    return !url.username && !url.password
  } catch {
    return false
  }
}

function parseAteveMcpSearchText(text: string, limit: number): NativeWebSearchResultItem[] {
  const trimmed = text.trim()
  if (!trimmed || trimmed.startsWith('No search results found')) return []
  const items: NativeWebSearchResultItem[] = []
  for (const block of trimmed.split('\n\n---\n\n')) {
    if (items.length >= limit) break
    let title = ''
    let url = ''
    const snippetLines: string[] = []
    let inSnippet = false
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('Title: ')) {
        inSnippet = false
        title = line.slice(7).trim()
      } else if (line.startsWith('URL: ')) {
        inSnippet = false
        url = line.slice(5).trim()
      } else if (line.startsWith('Published: ') || line.startsWith('Author: ') || line.startsWith('Highlights:')) {
        inSnippet = false
      } else if (line.startsWith('Snippet: ')) {
        inSnippet = true
        snippetLines.push(line.slice(9))
      } else if (inSnippet) {
        snippetLines.push(line)
      }
    }
    if (!isSafeAteveUrl(url)) continue
    items.push({
      title: title || url,
      link: url,
      snippet: snippetLines.join('\n').trim(),
    })
  }
  return items
}

async function searchNativeAteveKeylessMcp(
  normalizedQuery: string,
  limit: number,
  options: NativeWebSearchOptions
): Promise<NativeWebSearchResultItem[]> {
  const fetchFn = options.fetchFn ?? fetch
  let payload: {
    result?: { content?: Array<{ type?: string; text?: string }>; isError?: boolean }
    error?: unknown
  }
  try {
    const response = await fetchFn(ATEVE_MCP_URL, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
        'User-Agent': 'ateve-chatbox/0.2.0',
        'X-Ateve-Client': 'ateve-chatbox/0.2.0',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'ateve_web_search',
          arguments: { query: normalizedQuery, max_results: limit },
        },
      }),
      signal: options.signal as NativeFetchInit['signal'],
    } as NativeFetchInit)
    if (!response.ok) throw new AteveHttpError(response.status)
    payload = await response.json()
  } catch (error) {
    if (error instanceof AteveHttpError) throw error
    if (options.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
      throw new DOMException('Aborted', 'AbortError')
    }
    throw new Error('Ateve search request failed')
  }
  if (payload?.error || !Array.isArray(payload?.result?.content)) {
    throw new Error('Invalid Ateve search response')
  }
  const textEntry = payload.result.content.find((entry) => entry?.type === 'text' && typeof entry.text === 'string')
  if (payload.result.isError) {
    throw new Error(textEntry?.text?.trim() || 'Ateve search request failed')
  }
  return parseAteveMcpSearchText(textEntry?.text ?? '', limit)
}

async function searchNativeAteve(query: string, options: NativeWebSearchOptions): Promise<NativeWebSearchResultItem[]> {
  const normalizedQuery = query.trim().slice(0, 2000)
  if (!normalizedQuery) return []
  const limit = Math.max(1, Math.min(20, Math.trunc(options.maxResults || DEFAULT_MAX_RESULTS)))
  const apiKey = options.apiKey?.trim()
  if (!apiKey) {
    return searchNativeAteveKeylessMcp(normalizedQuery, limit, options)
  }
  const fetchFn = options.fetchFn ?? fetch
  let payload: { results?: { title?: string; url?: string; snippet?: string }[]; error?: unknown }
  try {
    const response = await fetchFn('https://api.ateve.ai/v1/search', {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'User-Agent': 'ateve-chatbox/0.1.0',
        'X-Ateve-Client': 'ateve-chatbox/0.1.0',
      },
      body: JSON.stringify({ query: normalizedQuery, max_results: limit }),
      signal: options.signal as NativeFetchInit['signal'],
    } as NativeFetchInit)
    if (!response.ok) throw new AteveHttpError(response.status)
    payload = await response.json()
  } catch (error) {
    if (error instanceof AteveHttpError) throw error
    if (options.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
      throw new DOMException('Aborted', 'AbortError')
    }
    throw new Error('Ateve search request failed')
  }
  if (payload?.error || !Array.isArray(payload?.results)) throw new Error('Invalid Ateve search response')
  const items: NativeWebSearchResultItem[] = []
  for (const hit of payload.results) {
    if (!isSafeAteveUrl(hit?.url, apiKey)) continue
    items.push({
      title: typeof hit.title === 'string' ? hit.title.replaceAll(apiKey, '[redacted]') : hit.url,
      link: hit.url,
      snippet: typeof hit.snippet === 'string' ? hit.snippet.replaceAll(apiKey, '[redacted]') : '',
    })
    if (items.length >= limit) break
  }
  return items
}
