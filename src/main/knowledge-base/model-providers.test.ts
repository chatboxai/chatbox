import { describe, expect, it, vi } from 'vitest'
import { ON_DEVICE_EMBEDDING_MODEL, ON_DEVICE_EMBEDDING_MODEL_STRING } from '../../shared/on-device-embedding'

const createModel = vi.hoisted(() => vi.fn())
const getSettings = vi.hoisted(() => vi.fn(() => ({ providers: {} })))
const mockEmbedMany = vi.hoisted(() => vi.fn())

vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>()
  return {
    ...actual,
    embedMany: mockEmbedMany,
  }
})
vi.mock('../adapters', () => ({ createModel }))
vi.mock('../adapters/sentry', () => ({ sentry: { withScope: vi.fn(), captureException: vi.fn() } }))
vi.mock('../store-node', () => ({ getSettings, store: { get: vi.fn() } }))
vi.mock('../util', () => ({ getLogger: () => ({ error: vi.fn(), debug: vi.fn(), info: vi.fn() }) }))
vi.mock('./db', () => ({ getDatabase: vi.fn() }))

import {
  createEmbeddingProviderFromModelString,
  resolveEffectiveRerankModelString,
  validateEmbeddingModel,
} from './model-providers'

describe('createEmbeddingProviderFromModelString', () => {
  it('returns the on-device model without a provider configuration', async () => {
    const model = await createEmbeddingProviderFromModelString(ON_DEVICE_EMBEDDING_MODEL_STRING)
    expect(model).toMatchObject({
      specificationVersion: 'v4',
      provider: 'on-device',
      modelId: ON_DEVICE_EMBEDDING_MODEL.id,
    })
    expect(createModel).not.toHaveBeenCalled()
    expect(getSettings).not.toHaveBeenCalled()
  })

  it('rejects an on-device model it does not know', async () => {
    await expect(createEmbeddingProviderFromModelString('on-device:bge-m3@1-int8')).rejects.toThrow(
      'Unknown on-device embedding model: bge-m3@1-int8'
    )
  })
})

describe('validateEmbeddingModel', () => {
  it('passes when the embedding model returns a non-empty vector', async () => {
    mockEmbedMany.mockResolvedValueOnce({ embeddings: [[0.1, 0.2, 0.3]] })
    await expect(validateEmbeddingModel(ON_DEVICE_EMBEDDING_MODEL_STRING)).resolves.toBeUndefined()
    expect(mockEmbedMany).toHaveBeenCalledTimes(1)
  })

  it('throws when the embedding model returns an empty vector', async () => {
    mockEmbedMany.mockResolvedValueOnce({ embeddings: [[]] })
    await expect(validateEmbeddingModel(ON_DEVICE_EMBEDDING_MODEL_STRING)).rejects.toThrow(
      'Embedding model returned an empty vector'
    )
  })

  it('surfaces provider errors before creating a knowledge base', async () => {
    mockEmbedMany.mockRejectedValueOnce(new Error('404 model does not exist'))
    await expect(validateEmbeddingModel(ON_DEVICE_EMBEDDING_MODEL_STRING)).rejects.toThrow('404 model does not exist')
  })
})

describe('resolveEffectiveRerankModelString', () => {
  it('suppresses global cloud rerank when KB inherits global on-device default embedding', () => {
    getSettings.mockReturnValueOnce({
      providers: {},
      extension: {
        knowledgeBase: {
          models: {
            embedding: ON_DEVICE_EMBEDDING_MODEL_STRING,
            rerank: 'cohere:rerank-v3',
          },
        },
      },
    } as never)
    expect(resolveEffectiveRerankModelString('', '')).toBeUndefined()
  })
})
