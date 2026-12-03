/**
 * Rerank client for the AssetFeed models API.
 *
 *   POST {apiHost}/rerank
 *   body:   { model, query, documents, top_n }
 *   result: { results: [{ index, relevance_score }] }
 *
 * The endpoint accepts up to 100 documents per request, so larger lists are
 * sent in chunks and merged by score.
 */

import type { RerankClientArgs, RerankClientResponse } from './dashscope-rerank-client'

export const ASSETFEED_RERANK_TIMEOUT_MS = 30_000
export const ASSETFEED_MAX_RERANK_DOCUMENTS = 100

export function isAssetFeedHost(apiHost: string | undefined | null): boolean {
  return !!apiHost && apiHost.toLowerCase().includes('api.assetfeed.com')
}

export class AssetFeedRerankClient {
  private readonly apiHost: string
  private readonly token: string

  constructor(options: { apiHost?: string; token?: string }) {
    this.apiHost = (options.apiHost ?? '').trim().replace(/\/+$/, '')
    this.token = options.token ?? ''
  }

  async rerank({ query, documents, model, topN }: RerankClientArgs): Promise<RerankClientResponse> {
    if (!documents.length) {
      return { results: [] }
    }

    const results: RerankClientResponse['results'] = []
    for (let offset = 0; offset < documents.length; offset += ASSETFEED_MAX_RERANK_DOCUMENTS) {
      const chunk = documents.slice(offset, offset + ASSETFEED_MAX_RERANK_DOCUMENTS)
      const chunkResults = await this.rerankChunk(query, chunk, model)
      for (const item of chunkResults) {
        results.push({ index: item.index + offset, relevanceScore: item.relevanceScore })
      }
    }

    results.sort((a, b) => b.relevanceScore - a.relevanceScore)
    return { results: topN && topN > 0 ? results.slice(0, topN) : results }
  }

  private async rerankChunk(query: string, documents: string[], model: string): Promise<RerankClientResponse['results']> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), ASSETFEED_RERANK_TIMEOUT_MS)

    let data: { results?: Array<{ index?: unknown; relevance_score?: unknown }> }
    try {
      const response = await fetch(`${this.apiHost}/rerank`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.token}`,
        },
        body: JSON.stringify({ model, query, documents, top_n: documents.length }),
        signal: controller.signal,
      })

      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        throw new Error(`AssetFeed rerank request failed: HTTP ${response.status} ${detail.slice(0, 300)}`)
      }

      data = await response.json()
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error(`AssetFeed rerank request timed out after ${ASSETFEED_RERANK_TIMEOUT_MS}ms`)
      }
      throw error
    } finally {
      clearTimeout(timer)
    }

    const results = (Array.isArray(data?.results) ? data.results : [])
      .filter((item) => typeof item?.index === 'number' && typeof item?.relevance_score === 'number')
      .map((item) => ({ index: item.index as number, relevanceScore: item.relevance_score as number }))

    // Throwing lets the caller fall back to the un-reranked results.
    if (results.length === 0) {
      throw new Error('AssetFeed rerank returned no parsable results (unexpected response shape)')
    }
    return results
  }
}
