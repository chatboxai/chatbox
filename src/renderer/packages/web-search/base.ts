import { CapacitorHttp, type HttpOptions, type HttpResponse } from '@capacitor/core'
import type { SearchResult } from '@shared/types'
import { type FetchOptions, ofetch } from 'ofetch'
import platform from '@/platform'
import { CHATBOX_BUILD_PLATFORM } from '@/variables'

const IOS_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
const ANDROID_USER_AGENT =
  'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36'
const FALLBACK_MOBILE_USER_AGENT =
  'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36'

export interface ParseLinkResult {
  url: string
  title: string
  content: string
}

function formatHeaders(headers: HeadersInit | undefined): Record<string, string> {
  if (!headers) return {}

  const result: Record<string, string> = {}
  new Headers(headers).forEach((value, key) => {
    result[key] = value
  })
  return result
}

function getMobileUserAgent() {
  switch (CHATBOX_BUILD_PLATFORM) {
    case 'ios':
      return IOS_USER_AGENT
    case 'android':
      return ANDROID_USER_AGENT
    default:
      return FALLBACK_MOBILE_USER_AGENT
  }
}

async function requestMobile(url: string, options: FetchOptions): Promise<HttpResponse> {
  const headers = formatHeaders(options.headers)
  headers['user-agent'] ??= getMobileUserAgent()
  const request: HttpOptions = {
    url,
    method: options.method ?? 'GET',
    headers,
    params: options.query,
    data: options.body,
    responseType: options.responseType === 'text' || options.responseType === 'json' ? options.responseType : undefined,
  }
  const signal = options.signal
  if (!signal) return CapacitorHttp.request(request)
  if (signal.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')

  // Capacitor cannot stop an in-flight request. Reject immediately and discard its late result.
  let onAbort: (() => void) | undefined
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([aborted, CapacitorHttp.request(request)])
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}

abstract class WebSearch {
  abstract search(query: string, signal?: AbortSignal): Promise<SearchResult>

  supportsParseLink = false

  /**
   * Parse/extract readable content from a URL.
   * Override in subclasses that support this capability.
   */
  async parseLink(_url: string, _signal?: AbortSignal): Promise<ParseLinkResult | null> {
    return null
  }

  /**
   * Fetch-compatible wrapper for shared implementations
   * (native-web-search.ts) that take a `fetchFn: typeof fetch`. Keeps the
   * mobile CapacitorHttp path (CORS bypass) working for shared providers.
   */
  fetchCompat: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const headers = formatHeaders(init?.headers as HeadersInit | undefined)
    let body: unknown = init?.body
    const contentType = Object.entries(headers).find(([key]) => key.toLowerCase() === 'content-type')?.[1]
    if (typeof body === 'string' && contentType?.includes('application/json')) {
      try {
        body = JSON.parse(body)
      } catch {}
    }
    const options: FetchOptions = {
      method: (init?.method ?? 'GET') as FetchOptions['method'],
      headers,
      body: body as FetchOptions['body'],
      signal: init?.signal ?? undefined,
      responseType: 'json',
    }
    const { data, status } =
      platform.type === 'mobile'
        ? await requestMobile(url, options)
        : { data: await this.fetch(url, options), status: 200 }
    const text = typeof data === 'string' ? data : JSON.stringify(data)
    const empty = status === 204 || status === 205 || status === 304
    return new Response(empty ? null : text, { status, headers: { 'content-type': 'application/json' } })
  }

  async fetch(url: string, options: FetchOptions) {
    if (platform.type === 'mobile') return (await requestMobile(url, options)).data
    return ofetch(url, options)
  }
}

export default WebSearch
