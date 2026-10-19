import '@shared/providers/builtin-registration'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const registry = {
  openai: {
    'gpt-4o': {
      modelId: 'gpt-4o',
      type: 'chat' as const,
      capabilities: [],
      contextWindow: 400_000,
      maxOutput: 128_000,
    },
    'gpt-4.1': {
      modelId: 'gpt-4.1',
      type: 'chat' as const,
      capabilities: [],
      contextWindow: 1_047_576,
      maxOutput: 32_768,
    },
  },
  'github-copilot': {
    'gpt-4o': {
      modelId: 'gpt-4o',
      type: 'chat' as const,
      capabilities: [],
      contextWindow: 128_000,
      maxOutput: 4_096,
    },
  },
}

const { requestUnknownModelRegistryRefresh } = vi.hoisted(() => ({
  requestUnknownModelRegistryRefresh: vi.fn<() => Promise<typeof registry> | null>(() => null),
}))

vi.mock('./fetch', () => ({
  fetchAndUpdateRegistry: vi.fn(),
  forceRefreshRegistry: vi.fn(),
  getRegistry: vi.fn(async () => registry),
  getRegistrySync: vi.fn(() => registry),
  getRegistryVersion: vi.fn(() => 0),
  prefetchModelRegistry: vi.fn(),
  requestUnknownModelRegistryRefresh,
  subscribeRegistry: vi.fn(() => () => {}),
}))

const openai = (modelId: string) => ({ providerId: 'openai', modelId })
const copilot = (modelId: string) => ({ providerId: 'github-copilot', modelId })

describe('provider-aware model-registry lookups', () => {
  beforeEach(() => {
    requestUnknownModelRegistryRefresh.mockReset()
    requestUnknownModelRegistryRefresh.mockReturnValue(null)
  })

  it('prefers the selected provider registry when model ids overlap', async () => {
    const { getModelContextWindow, getModelContextWindowSync } = await import('./index')

    expect(getModelContextWindowSync(openai('gpt-4o'))).toBe(400_000)
    expect(getModelContextWindowSync(copilot('gpt-4o'))).toBe(128_000)
    await expect(getModelContextWindow(copilot('gpt-4o'))).resolves.toBe(128_000)
    expect(requestUnknownModelRegistryRefresh).not.toHaveBeenCalled()
  })

  it('supports provider-scoped prefix matches for fine-tuned model ids', async () => {
    const { getModelContextWindowSync } = await import('./index')

    expect(getModelContextWindowSync(openai('gpt-4o:ft-team'))).toBe(400_000)
    expect(getModelContextWindowSync(copilot('gpt-4o:ft-team'))).toBe(128_000)
    expect(requestUnknownModelRegistryRefresh).not.toHaveBeenCalled()
  })

  it('uses the configured context window before catalog data', async () => {
    const { getModelContextWindowSync } = await import('./index')

    expect(getModelContextWindowSync({ ...openai('gpt-4o'), contextWindow: 32_000 })).toBe(32_000)
    expect(getModelContextWindowSync({ providerId: 'ollama', modelId: 'gpt-4o', contextWindow: 8_192 })).toBe(8_192)
  })

  it("gives local and custom providers no other provider's window and no catalog refresh", async () => {
    const { getModelContextWindowSync, resolveModelContextWindowSync } = await import('./index')
    const { FALLBACK_CONTEXT_WINDOW_TOKENS } = await import('@shared/model-registry/context-window')

    expect(getModelContextWindowSync({ providerId: 'ollama', modelId: 'gpt-4.1' })).toBeNull()
    expect(getModelContextWindowSync({ providerId: 'custom-provider-1', modelId: 'gpt-4.1' })).toBeNull()
    expect(resolveModelContextWindowSync({ providerId: 'ollama', modelId: 'gpt-4.1' })).toBe(
      FALLBACK_CONTEXT_WINDOW_TOKENS
    )
    expect(requestUnknownModelRegistryRefresh).not.toHaveBeenCalled()
  })

  it('refreshes models.dev immediately when a catalog provider misses the model', async () => {
    const { getModelContextWindowSync } = await import('./index')

    expect(getModelContextWindowSync(openai('brand-new-model'))).toBeNull()
    expect(requestUnknownModelRegistryRefresh).toHaveBeenCalledTimes(1)
  })

  it('awaits the unknown-model refresh before resolving an async miss', async () => {
    let released = false
    requestUnknownModelRegistryRefresh.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          queueMicrotask(() => {
            released = true
            resolve(registry)
          })
        })
    )

    const { getModelContextWindow } = await import('./index')
    const pending = getModelContextWindow(openai('brand-new-model'))
    expect(released).toBe(false)
    await expect(pending).resolves.toBeNull()
    expect(released).toBe(true)
  })
})
