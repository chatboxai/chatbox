import { embedMany } from 'ai'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EMBEDDING_QUERY_PROVIDER_OPTIONS, ON_DEVICE_EMBEDDING_MODEL } from '../../shared/on-device-embedding'

const embedInWorker = vi.hoisted(() => vi.fn())
const isInstalled = vi.hoisted(() => vi.fn())
vi.mock('./process', () => ({ embedInWorker }))
vi.mock('./model', () => ({
  getOnDeviceEmbeddingDirs: () => ({ modelDir: '/models/e5', runtimeDir: '/models/ort' }),
  isOnDeviceEmbeddingInstalled: isInstalled,
}))

import { createOnDeviceEmbeddingModel } from './embedding-model'

beforeEach(() => {
  isInstalled.mockReset().mockResolvedValue(true)
  embedInWorker.mockReset().mockImplementation(async ({ values }: { values: string[] }) => ({
    embeddings: values.map((value) => [value.length]),
    tokens: values.length,
  }))
})

describe('createOnDeviceEmbeddingModel', () => {
  it('embeds values as passages through the worker', async () => {
    const model = createOnDeviceEmbeddingModel(ON_DEVICE_EMBEDDING_MODEL.id)
    const result = await embedMany({ model, values: ['a', 'bb'], maxRetries: 0 })
    expect(result.embeddings).toEqual([[1], [2]])
    expect(result.usage.tokens).toBe(2)
    expect(embedInWorker).toHaveBeenCalledWith(
      { modelDir: '/models/e5', runtimeDir: '/models/ort', values: ['a', 'bb'], inputType: 'passage' },
      undefined
    )
  })

  it('embeds search queries as queries', async () => {
    const model = createOnDeviceEmbeddingModel(ON_DEVICE_EMBEDDING_MODEL.id)
    await embedMany({ model, values: ['q'], maxRetries: 0, providerOptions: EMBEDDING_QUERY_PROVIDER_OPTIONS })
    expect(embedInWorker.mock.calls[0][0]).toMatchObject({ inputType: 'query' })
  })

  it('sends large inputs in several calls, one at a time', async () => {
    const model = createOnDeviceEmbeddingModel(ON_DEVICE_EMBEDDING_MODEL.id)
    const values = Array.from({ length: 100 }, (_, i) => String(i))
    const result = await embedMany({ model, values, maxRetries: 0 })
    expect(result.embeddings).toHaveLength(100)
    expect(embedInWorker.mock.calls.map(([request]) => request.values.length)).toEqual([64, 36])
  })

  it('asks for a download when the model is missing', async () => {
    isInstalled.mockResolvedValue(false)
    const model = createOnDeviceEmbeddingModel(ON_DEVICE_EMBEDDING_MODEL.id)
    await expect(embedMany({ model, values: ['a'], maxRetries: 0 })).rejects.toThrow(
      "The on-device embedding model isn't downloaded. Download it in Settings → Local Models."
    )
    expect(embedInWorker).not.toHaveBeenCalled()
  })

  it('rejects model IDs it does not know', () => {
    expect(() => createOnDeviceEmbeddingModel('multilingual-e5-small@other')).toThrow(
      'Unknown on-device embedding model: multilingual-e5-small@other'
    )
  })
})
