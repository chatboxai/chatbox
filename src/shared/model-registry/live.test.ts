import { afterEach, describe, expect, it, vi } from 'vitest'
import '../providers/builtin-registration'
import { getRegistryModelMeta, setRuntimeRegistry } from './enrich'
import { createModelRegistryLoader, MODEL_REGISTRY_CACHE_KEY, type ModelRegistryCacheStore } from './live'
import type { ModelRegistryData, ModelsDevResponse } from './types'

function memoryStore(initial: Record<string, string> = {}): ModelRegistryCacheStore & { values: Map<string, string> } {
  const values = new Map(Object.entries(initial))
  return {
    values,
    get: async (key) => values.get(key) ?? null,
    set: async (key, value) => {
      values.set(key, value)
    },
  }
}

const response: ModelsDevResponse = {
  openai: {
    id: 'openai',
    name: 'OpenAI',
    doc: 'https://platform.openai.com/docs',
    models: {
      'live-test-model': {
        id: 'live-test-model',
        name: 'Live Test Model',
        family: 'gpt',
        reasoning: false,
        tool_call: true,
        structured_output: true,
        open_weights: false,
        modalities: { input: ['text'], output: ['text'] },
        limit: { context: 321_000, output: 8_000 },
        cost: { input: 1, output: 2 },
        release_date: '2026-01-01',
      },
    },
  },
}

const cachedRegistry: ModelRegistryData = {
  openai: {
    'cached-model': {
      modelId: 'cached-model',
      type: 'chat',
      capabilities: [],
      contextWindow: 77_000,
      maxOutput: 8_192,
    },
  },
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

afterEach(() => {
  setRuntimeRegistry(null)
})

describe('createModelRegistryLoader', () => {
  it('fetches models.dev into the runtime registry and the host cache', async () => {
    const cache = memoryStore()
    const fetchImpl = vi.fn(async () => jsonResponse(response))
    const loader = createModelRegistryLoader({ cache, fetch: fetchImpl })

    await loader.getRegistry()

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(getRegistryModelMeta('openai', 'live-test-model')?.contextWindow).toBe(321_000)
    expect(getRegistryModelMeta('openai-responses', 'live-test-model')?.contextWindow).toBe(321_000)
    expect(cache.values.get(MODEL_REGISTRY_CACHE_KEY)).toContain('live-test-model')
    expect(loader.getRegistryVersion()).toBe(1)
  })

  it('applies a fresh host cache without fetching', async () => {
    const cache = memoryStore({
      [MODEL_REGISTRY_CACHE_KEY]: JSON.stringify({ data: cachedRegistry, timestamp: Date.now() }),
    })
    const fetchImpl = vi.fn(async () => jsonResponse(response))
    const loader = createModelRegistryLoader({ cache, fetch: fetchImpl })

    await loader.prefetchModelRegistry()

    expect(fetchImpl).not.toHaveBeenCalled()
    expect(getRegistryModelMeta('openai', 'cached-model')?.contextWindow).toBe(77_000)
  })

  it('keeps the stale cache when the refresh fails', async () => {
    const cache = memoryStore({
      [MODEL_REGISTRY_CACHE_KEY]: JSON.stringify({ data: cachedRegistry, timestamp: 0 }),
    })
    const fetchImpl = vi.fn(async () => new Response('', { status: 503 }))
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const loader = createModelRegistryLoader({ cache, fetch: fetchImpl })

    const registry = await loader.getRegistry()

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(registry.openai?.['cached-model']?.contextWindow).toBe(77_000)
    expect(getRegistryModelMeta('openai', 'cached-model')?.contextWindow).toBe(77_000)
  })

  it('throttles unknown-model refreshes after a recent attempt', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(response))
    const loader = createModelRegistryLoader({ cache: memoryStore(), fetch: fetchImpl })

    await loader.requestUnknownModelRegistryRefresh()
    expect(loader.requestUnknownModelRegistryRefresh()).toBeNull()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})
