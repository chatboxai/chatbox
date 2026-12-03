import { describe, expect, it } from 'vitest'
import { getProviderDefinition } from '../index'
import { assetFeedProvider } from './assetfeed'
import AssetFeed, { ASSETFEED_MAX_EMBEDDINGS_PER_CALL } from './models/assetfeed'

describe('AssetFeed provider definition', () => {
  it('is registered with the models API host and embedding + rerank models', () => {
    expect(getProviderDefinition('assetfeed')).toBeDefined()
    expect(assetFeedProvider.defaultSettings?.apiHost).toBe('https://api.assetfeed.com/api/v1/models')
    expect(assetFeedProvider.defaultSettings?.models?.map((m) => [m.modelId, m.type])).toEqual([
      ['assetfeed/assetfeed-embed-v1', 'embedding'],
      ['assetfeed/assetfeed-rerank-v1', 'rerank'],
    ])
  })

  it('limits embedding batches to 64 inputs', () => {
    const model = new AssetFeed(
      {
        apiKey: 'k',
        apiHost: 'https://api.assetfeed.com/api/v1/models',
        model: { modelId: 'assetfeed/assetfeed-embed-v1', type: 'embedding' },
      },
      {} as never
    )
    const embedding = (model as unknown as { getTextEmbeddingModel(o: object): { maxEmbeddingsPerCall?: number } }).getTextEmbeddingModel({})
    expect(embedding.maxEmbeddingsPerCall).toBe(ASSETFEED_MAX_EMBEDDINGS_PER_CALL)
    expect(ASSETFEED_MAX_EMBEDDINGS_PER_CALL).toBe(64)
  })
})
