import { afterEach, describe, expect, it, vi } from 'vitest'
import { SerpApiSearch } from './serpapi'

const { platform } = vi.hoisted(() => ({ platform: { type: 'desktop' } }))
vi.mock('@/platform', () => ({ default: platform }))

const apiKey = 'test-key+/= only'
const encodedKey = new URLSearchParams({ api_key: apiKey }).toString().slice('api_key='.length)
const echoedRequest = `Error for api_key=${apiKey} (${encodeURIComponent(apiKey)} or ${encodedKey})`

afterEach(() => {
  platform.type = 'desktop'
  vi.restoreAllMocks()
})

async function expectSafeFailure(search: Promise<unknown>, message: string, name = 'Error') {
  const error = await search.catch((reason: unknown) => reason)
  expect(error).toBeInstanceOf(Error)
  expect(error).toMatchObject({ message, name })
  expect(error).not.toHaveProperty('cause')
  for (const secret of [apiKey, encodeURIComponent(apiKey), encodedKey]) {
    expect((error as Error).stack).not.toContain(secret)
  }
}

describe('SerpApiSearch', () => {
  it('sends an attributed Google request and maps only complete organic results', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        organic_results: [
          { title: ' Chatbox ', link: 'https://chatboxai.app/', snippet: 'AI client', displayed_link: 'chatboxai.app' },
          { title: 'Another page', link: 'https://example.com/' },
          { title: 'No destination' },
          { title: 'Unsafe destination', link: 'javascript:alert(1)' },
          { title: ' ', link: 'https://example.com/blank' },
          null,
        ],
      })
    )
    const signal = new AbortController().signal

    await expect(new SerpApiSearch(` ${apiKey} `).search('Chatbox + AI', signal)).resolves.toEqual({
      items: [
        { title: 'Chatbox', link: 'https://chatboxai.app/', snippet: 'AI client' },
        { title: 'Another page', link: 'https://example.com/', snippet: '' },
      ],
    })

    expect(fetch).toHaveBeenCalledTimes(1)
    const [input, init] = fetch.mock.calls[0] ?? []
    const url = new URL(String(input))
    expect(`${url.origin}${url.pathname}`).toBe('https://serpapi.com/search')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      engine: 'google',
      q: 'Chatbox + AI',
      num: '10',
      source: 'chatbox',
      api_key: apiKey,
    })
    expect(init).toMatchObject({ method: 'GET', signal })
  })

  it.each(['web', 'mobile'])('does not send credentials from the %s app', async (type) => {
    platform.type = type
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected network request'))

    await expect(new SerpApiSearch(apiKey).search('Chatbox')).rejects.toThrow(
      'SerpApi is available in the desktop app.'
    )
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([undefined, "Google hasn't returned any results for this query."])(
    'returns an empty list for a successful search without results (error: %s)',
    async (error) => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ search_metadata: { status: 'Success' }, error }))

      await expect(new SerpApiSearch(apiKey).search('no results')).resolves.toEqual({ items: [] })
    }
  )

  it('uses the configured engine and maps Google News stories', async () => {
    const result = { title: 'A headline', link: 'https://example.com/news' }
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ news_results: [{ stories: [result] }] }))

    await expect(new SerpApiSearch(apiKey, ' google_news ').search('today')).resolves.toEqual({
      items: [{ ...result, snippet: '' }],
    })
    expect(new URL(String(fetch.mock.calls[0]?.[0])).searchParams.get('engine')).toBe('google_news')
  })

  it.each([
    [401, 'SerpApi rejected the API key (HTTP 401).'],
    [429, 'SerpApi rate limit reached (HTTP 429).'],
    [200, 'SerpApi returned a search error.'],
  ])('discards the request URL and response body on HTTP %i errors', async (status, message) => {
    const searchMetadata = status === 200 ? { status: 'Error' } : undefined
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ error: echoedRequest, search_metadata: searchMetadata }, { status }))

    await expectSafeFailure(new SerpApiSearch(apiKey).search('Chatbox'), message)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('discards raw and encoded keys from network errors and their causes', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError(echoedRequest, { cause: new Error(echoedRequest) }))

    await expectSafeFailure(new SerpApiSearch(apiKey).search('Chatbox'), 'SerpApi search request failed.')
  })

  it('preserves cancellation without exposing the abort reason', async () => {
    const controller = new AbortController()
    controller.abort(new Error(echoedRequest))
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(controller.signal.reason)

    await expectSafeFailure(
      new SerpApiSearch(apiKey).search('Chatbox', controller.signal),
      'SerpApi search was canceled.',
      'AbortError'
    )
  })
})
