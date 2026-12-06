import { afterEach, describe, expect, it, vi } from 'vitest'
import { AssetFeedRerankClient, isAssetFeedHost } from './assetfeed-rerank-client'

const HOST = 'https://api.assetfeed.com/api/v1/models'

function mockFetch() {
  const calls: Array<{ url: string; body: { documents: string[]; query: string; model: string } }> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { body: string }) => {
      const body = JSON.parse(init.body)
      calls.push({ url, body })
      // Score is the document's own number, so merged order is predictable.
      const results = body.documents.map((d: string, index: number) => ({ index, relevance_score: Number(d) }))
      return { ok: true, json: async () => ({ results }) }
    })
  )
  return calls
}

afterEach(() => vi.unstubAllGlobals())

describe('isAssetFeedHost', () => {
  it('matches the AssetFeed API host only', () => {
    expect(isAssetFeedHost(HOST)).toBe(true)
    expect(isAssetFeedHost('https://api.cohere.com')).toBe(false)
    expect(isAssetFeedHost(undefined)).toBe(false)
  })
})

describe('AssetFeedRerankClient', () => {
  it('posts to {host}/rerank and maps relevance_score', async () => {
    const calls = mockFetch()
    const client = new AssetFeedRerankClient({ apiHost: `${HOST}/`, token: 'k' })
    const res = await client.rerank({ query: 'q', documents: ['1', '3', '2'], model: 'assetfeed/assetfeed-rerank-v1', topN: 2 })
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe(`${HOST}/rerank`)
    expect(res.results).toEqual([
      { index: 1, relevanceScore: 3 },
      { index: 2, relevanceScore: 2 },
    ])
  })

  it('splits more than 100 documents into requests and keeps original indexes', async () => {
    const calls = mockFetch()
    const client = new AssetFeedRerankClient({ apiHost: HOST, token: 'k' })
    const documents = Array.from({ length: 150 }, (_, i) => String(i))
    const res = await client.rerank({ query: 'q', documents, model: 'm', topN: 3 })
    expect(calls.map((c) => c.body.documents.length)).toEqual([100, 50])
    expect(res.results.map((r) => r.index)).toEqual([149, 148, 147])
  })

  it('throws on an HTTP error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 402, text: async () => 'no credits' })))
    const client = new AssetFeedRerankClient({ apiHost: HOST, token: 'k' })
    await expect(client.rerank({ query: 'q', documents: ['a'], model: 'm' })).rejects.toThrow('HTTP 402')
  })
})
