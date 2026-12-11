import { resolveProviderModelInfo } from '@shared/providers/model-config'
import { beforeEach, describe, expect, it } from 'vitest'
import { getConfiguredContextWindow, getEffectiveContextWindow } from './context-pressure'
import { clearRuntimeContextWindows, refreshRuntimeContextWindow } from './runtime-context'

describe('getConfiguredContextWindow', () => {
  it('reads the matching provider model window', () => {
    expect(
      getConfiguredContextWindow(
        {
          providers: {
            openai: {
              models: [{ modelId: 'gpt-4o', contextWindow: 128_000 }],
            },
          },
        },
        'openai',
        'gpt-4o'
      )
    ).toBe(128_000)
  })

  it('falls back to built-in defaults and the provider catalog like model creation', () => {
    expect(getConfiguredContextWindow({}, 'deepseek', 'deepseek-v4-flash')).toBe(
      resolveProviderModelInfo({ modelId: 'deepseek-v4-flash' }, 'deepseek').contextWindow
    )
    expect(getConfiguredContextWindow({}, 'deepseek', 'deepseek-v4-flash')).toBeGreaterThan(0)
  })

  it('returns undefined when no source knows the model', () => {
    expect(getConfiguredContextWindow({}, 'custom-provider', 'private-model')).toBeUndefined()
    expect(getConfiguredContextWindow({}, undefined, undefined)).toBeUndefined()
  })
})

describe('getEffectiveContextWindow', () => {
  const settings = { providers: { ollama: { models: [{ modelId: 'qwen3', contextWindow: 40_960 }] } } }
  beforeEach(() => clearRuntimeContextWindows())

  it('uses the configured window until the runtime context is known', () => {
    expect(getEffectiveContextWindow(settings, 'ollama', 'qwen3')).toBe(40_960)
  })

  it('caps the configured window by a smaller runtime context', async () => {
    await refreshRuntimeContextWindow('ollama', 'qwen3', async () => 4096)
    expect(getEffectiveContextWindow(settings, 'ollama', 'qwen3')).toBe(4096)
  })

  it('keeps the configured window when the runtime context is larger', async () => {
    await refreshRuntimeContextWindow('ollama', 'qwen3', async () => 131_072)
    expect(getEffectiveContextWindow(settings, 'ollama', 'qwen3')).toBe(40_960)
  })

  it('uses the runtime context when nothing is configured', async () => {
    await refreshRuntimeContextWindow('ollama', 'private-model', async () => 8192)
    expect(getEffectiveContextWindow({}, 'ollama', 'private-model')).toBe(8192)
  })
})
