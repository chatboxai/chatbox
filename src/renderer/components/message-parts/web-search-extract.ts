import type { SearchResultItem } from '@shared/types'

export interface WebSearchPartLike {
  args?: unknown
  result?: unknown
  providerExecuted?: boolean
  state?: string
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined
}

/**
 * True when the tool result came from a server-executed Responses `web_search`
 * (OpenAI `web_search_call` output item) rather than Chatbox's client-side search
 * function. Its payload is `{ action: { type: 'search', query, sources? } }` instead
 * of `{ searchResults: [...] }`.
 */
export function isNativeServerWebSearchPart(part: WebSearchPartLike): boolean {
  if (part.providerExecuted === true) return true
  const result = asRecord(part.result)
  return Boolean(asRecord(result?.action))
}

export function extractSearchResults(part: WebSearchPartLike): SearchResultItem[] {
  const result = asRecord(part.result)
  if (!result) return []
  if (Array.isArray(result.searchResults)) {
    return result.searchResults.filter(
      (item): item is SearchResultItem =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as SearchResultItem).title === 'string' &&
        typeof (item as SearchResultItem).link === 'string' &&
        typeof (item as SearchResultItem).snippet === 'string'
    )
  }
  // OpenAI Responses native web_search: sources live on action.sources with `url`/`title`.
  const action = asRecord(result.action)
  if (Array.isArray(action?.sources)) {
    const items: SearchResultItem[] = []
    for (const source of action.sources) {
      const record = asRecord(source)
      if (typeof record?.url !== 'string' || !record.url) continue
      const title = typeof record.title === 'string' && record.title.trim() ? record.title : record.url
      const snippet = typeof record.snippet === 'string' ? record.snippet : ''
      items.push({ title, link: record.url, snippet })
    }
    return items
  }
  return []
}

export function extractSearchQueries(parts: WebSearchPartLike[]): string[] {
  const queries: string[] = []
  const push = (value: unknown) => {
    if (typeof value === 'string' && value.trim()) queries.push(value.trim())
  }
  for (const part of parts) {
    const before = queries.length
    const args = asRecord(part.args)
    push(args?.query)
    if (Array.isArray(args?.queries)) args.queries.forEach(push)

    if (queries.length === before) {
      const result = asRecord(part.result)
      const action = asRecord(result?.action)
      push(action?.query)
      if (Array.isArray(action?.queries)) action.queries.forEach(push)
    }
  }
  return queries
}

/** Whether a completed web_search card had neither results nor any completed search work to show. */
export function isWebSearchEmptyResult(parts: WebSearchPartLike[]): boolean {
  const allDone = parts.every((p) => p.state === 'result' || p.state === 'error')
  const hasError = parts.some((p) => p.state === 'error') && !parts.some((p) => p.state === 'call')
  const count = parts.reduce((sum, p) => sum + extractSearchResults(p).length, 0)
  // A server-side search whose summary lives in the answer text (and may omit
  // sources on some gateways) is still a successful search.
  const anyNative = parts.some((p) => isNativeServerWebSearchPart(p) && p.state !== 'error')
  return allDone && !hasError && count === 0 && !anyNative
}
