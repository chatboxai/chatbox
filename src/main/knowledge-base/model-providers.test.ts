import { describe, expect, it, vi } from 'vitest'
import { ON_DEVICE_EMBEDDING_MODEL, ON_DEVICE_EMBEDDING_MODEL_STRING } from '../../shared/on-device-embedding'

const createModel = vi.hoisted(() => vi.fn())
const getSettings = vi.hoisted(() => vi.fn(() => ({ providers: {} })))

vi.mock('../adapters', () => ({ createModel }))
vi.mock('../adapters/sentry', () => ({ sentry: { withScope: vi.fn(), captureException: vi.fn() } }))
vi.mock('../store-node', () => ({ getSettings, store: { get: vi.fn() } }))
vi.mock('../util', () => ({ getLogger: () => ({ error: vi.fn(), debug: vi.fn(), info: vi.fn() }) }))
vi.mock('./db', () => ({ getDatabase: vi.fn() }))

import { createEmbeddingProviderFromModelString } from './model-providers'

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
