import { ChatboxAIAPIError } from '@shared/models/errors'
import { describe, expect, it, vi } from 'vitest'
import { QUERIT_CONTENTS_URL, QUERIT_SEARCH_URL, QueritSearch } from './querit'

describe('QueritSearch', () => {
  it('routes search through WebSearch.fetch (CapacitorHttp on mobile) and maps results', async () => {
    const search = new QueritSearch('querit-key', 3, 'd7')
    const fetchSpy = vi.spyOn(search, 'fetch').mockResolvedValue({
      error_code: 200,
      error_msg: '',
      results: {
        result: [{ title: 'Querit Docs', url: 'https://www.querit.ai/en/docs', snippet: 'Official docs' }],
      },
    } as never)

    await expect(search.search('Querit')).resolves.toEqual({
      items: [{ title: 'Querit Docs', link: 'https://www.querit.ai/en/docs', snippet: 'Official docs' }],
    })
    const [url, options] = fetchSpy.mock.calls[0]
    expect(url).toBe(QUERIT_SEARCH_URL)
    expect(options).toMatchObject({
      method: 'POST',
      headers: { authorization: 'Bearer querit-key' },
      body: { query: 'Querit', count: 3, filters: { timeRange: { date: 'd7' } } },
    })
  })

  it('reads pages through Querit Contents API via parseLink', async () => {
    const search = new QueritSearch('querit-key')
    const fetchSpy = vi.spyOn(search, 'fetch').mockResolvedValue({
      error_code: 200,
      error_msg: '',
      results: [
        {
          id: 'p1',
          url: 'https://example.com/article',
          content: '# Example article',
          extrasMeta: { title: 'Example article' },
        },
      ],
      statuses: [{ id: 'p1', status: 'success' }],
    } as never)

    expect(search.supportsParseLink).toBe(true)
    await expect(search.parseLink('https://example.com/article')).resolves.toEqual({
      url: 'https://example.com/article',
      title: 'Example article',
      content: '# Example article',
    })
    const [url, options] = fetchSpy.mock.calls[0]
    expect(url).toBe(QUERIT_CONTENTS_URL)
    expect(options).toMatchObject({
      method: 'POST',
      headers: { authorization: 'Bearer querit-key', accept: 'application/json' },
      body: { urls: ['https://example.com/article'], format: 'markdown', extrasMeta: true },
    })
  })

  it('wraps HTTP and page failures in ChatboxAIAPIError(parse_link_failed)', async () => {
    const search = new QueritSearch('querit-key')
    vi.spyOn(search, 'fetch').mockRejectedValue(
      Object.assign(new Error('[POST] "https://api.querit.ai/v1/contents": 403 Forbidden'), {
        status: 403,
        data: { error_msg: 'Contents quota exhausted' },
      })
    )

    const error = await search.parseLink('https://example.com').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ChatboxAIAPIError)
    expect((error as ChatboxAIAPIError).detail.name).toBe('parse_link_failed')
    expect((error as Error).message).toContain('403')
    expect((error as Error).message).toContain('Contents quota exhausted')
  })

  it('preserves AbortError when cancelled', async () => {
    const search = new QueritSearch('querit-key')
    vi.spyOn(search, 'fetch').mockRejectedValue(new DOMException('Aborted', 'AbortError'))
    await expect(search.parseLink('https://example.com')).rejects.toMatchObject({ name: 'AbortError' })
  })
})
