import { describe, expect, it, vi } from 'vitest'
import type { ModelDependencies } from '../../../types/adapters'
import Ollama from './ollama'

function createDependencies(apiRequest = vi.fn()): ModelDependencies {
  return {
    request: { fetchWithOptions: vi.fn(), apiRequest },
    storage: { saveImage: vi.fn(), getImage: vi.fn() },
    sentry: { captureException: vi.fn(), withScope: vi.fn() },
    getRemoteConfig: vi.fn(),
    platformType: 'desktop',
  }
}

describe('Ollama runtime context', () => {
  it('reads the running context of the selected model from the service root', async () => {
    const apiRequest = vi.fn(async () => Response.json({ models: [{ name: 'qwen3:8b', context_length: 4096 }] }))
    const model = new Ollama(
      { ollamaHost: 'http://localhost:11434', model: { modelId: 'qwen3:8b' } },
      createDependencies(apiRequest)
    )
    const signal = new AbortController().signal

    await expect(model.getRuntimeContextWindow(signal)).resolves.toBe(4096)
    expect(apiRequest).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'http://localhost:11434/api/ps', method: 'GET', signal })
    )
  })
})
