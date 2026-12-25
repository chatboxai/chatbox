export const SERPAPI_SEARCH_URL = 'https://serpapi.com/search'
const SERPAPI_SEARCH_QUERY_PREFIX = `${SERPAPI_SEARCH_URL}?`

/** SerpApi requires a query-string credential; keep these URLs out of app logs. */
export function containsSerpApiSearchUrl(text?: string): boolean {
  return text?.includes(SERPAPI_SEARCH_QUERY_PREFIX) ?? false
}
