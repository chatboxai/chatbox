import { describe, expect, it, vi } from 'vitest'

const { mainFetch, getStoreBlob, setStoreBlob } = vi.hoisted(() => ({
  mainFetch: vi.fn(),
  getStoreBlob: vi.fn().mockResolvedValue(null),
  setStoreBlob: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('./main-fetch', () => ({ mainFetch }))
vi.mock('./store-node', () => ({ getStoreBlob, setStoreBlob }))

describe('main model registry startup', () => {
  it('fetches and caches provider models without another host initializing providers', async () => {
    vi.resetModules()
    mainFetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          openai: {
            models: {
              'startup-model': {
                id: 'startup-model',
                name: 'Startup model',
                tool_call: true,
                modalities: { input: ['text'], output: ['text'] },
                limit: { context: 65536, output: 8192 },
              },
            },
          },
        }),
        { status: 200 }
      )
    )
    const { mainModelRegistry } = await import('./model-registry')
    const registry = await mainModelRegistry.getRegistry()
    expect(registry.openai?.['startup-model']).toMatchObject({ contextWindow: 65536, capabilities: ['tool_use'] })
    expect(registry['openai-responses']?.['startup-model']).toEqual(registry.openai?.['startup-model'])
    expect(setStoreBlob).toHaveBeenCalledWith('model-registry-cache-v2', expect.any(String))
    const cached = JSON.parse(setStoreBlob.mock.calls[0][1] as string)
    expect(cached.data.openai['startup-model'].contextWindow).toBe(65536)
  })
})
