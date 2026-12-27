import { describe, expect, it, vi } from 'vitest'
import { fetchOllamaModels, fetchOllamaRuntimeContextWindow } from './ollama-models'

const base = 'http://localhost:11434'
const signal = new AbortController().signal

function routes(tags: unknown, ps: unknown = new Error('unsupported')) {
  return vi.fn(async (url: string) => {
    const value = url.endsWith('/api/ps') ? ps : tags
    if (value instanceof Error) throw value
    return value
  })
}

describe('Ollama metadata', () => {
  it('prefers list metadata and still reads configured parameters', async () => {
    const transport = {
      getJson: routes({
        models: [
          {
            name: 'renamed-model',
            capabilities: ['completion', 'tools', 'thinking'],
            details: { context_length: 40960 },
          },
        ],
      }),
      postJson: vi.fn().mockResolvedValue({ capabilities: ['completion'], parameters: 'num_ctx 8192' }),
    }
    expect(await fetchOllamaModels(base, transport, signal)).toEqual([
      { modelId: 'renamed-model', type: 'chat', capabilities: ['tool_use', 'reasoning'], contextWindow: 8192 },
    ])
    expect(transport.postJson).toHaveBeenCalledTimes(1)
  })
  it('reads show metadata on older services and uses the declared architecture for context', async () => {
    const transport = {
      getJson: routes({ models: [{ name: 'renamed-vision' }] }),
      postJson: vi.fn().mockResolvedValue({
        capabilities: ['completion', 'vision'],
        model_info: { 'general.architecture': 'qwen2', 'qwen2.context_length': 32768 },
      }),
    }
    expect(await fetchOllamaModels(base, transport, signal)).toEqual([
      { modelId: 'renamed-vision', type: 'chat', capabilities: ['vision'], contextWindow: 32768 },
    ])
  })
  it('keeps unknown metadata unknown if show fails and does not invent max output', async () => {
    const transport = {
      getJson: routes({ models: [{ name: 'qwen3:0.6b' }] }),
      postJson: vi.fn().mockRejectedValue(new Error('offline')),
    }
    expect(await fetchOllamaModels(base, transport, signal)).toEqual([{ modelId: 'qwen3:0.6b', type: 'chat' }])
  })
  it('preserves an explicit empty list and ignores invalid context metadata', async () => {
    const transport = {
      getJson: routes({ models: [{ name: 'model', capabilities: [] }] }),
      postJson: vi.fn().mockResolvedValue({
        capabilities: ['tools'],
        model_info: { 'general.architecture': 'qwen3', 'qwen3.context_length': -1 },
      }),
    }
    expect(await fetchOllamaModels(base, transport, signal)).toEqual([
      { modelId: 'model', type: 'chat', capabilities: [] },
    ])
  })
  it.each([
    { parameters: 'num_ctx 16384', expected: 16384 },
    { parameters: 'num_ctx 65536', expected: 40960 },
    { parameters: 'num_ctx 0', expected: 40960 },
    { parameters: 'temperature 0.7\r\nnum_ctx 8192\r\nstop "<|im_end|>"', expected: 8192 },
    { parameters: undefined, expected: 40960 },
  ])('bounds the configured num_ctx by the architecture window: $expected', async ({ parameters, expected }) => {
    const transport = {
      getJson: routes({ models: [{ name: 'model' }] }),
      postJson: vi.fn().mockResolvedValue({
        parameters,
        model_info: { 'general.architecture': 'qwen3', 'qwen3.context_length': 40960 },
      }),
    }
    expect((await fetchOllamaModels(base, transport, signal))[0].contextWindow).toBe(expected)
  })
  it('uses num_ctx when the architecture window is unknown', async () => {
    const transport = {
      getJson: routes({ models: [{ name: 'model' }] }),
      postJson: vi.fn().mockResolvedValue({ parameters: 'num_ctx 16384' }),
    }
    expect((await fetchOllamaModels(base, transport, signal))[0].contextWindow).toBe(16384)
  })
  it('reports the running context separately without changing the model context window', async () => {
    const transport = {
      getJson: routes(
        { models: [{ name: 'loaded' }, { name: 'idle' }] },
        { models: [{ name: 'loaded', context_length: 4096 }] }
      ),
      postJson: vi.fn().mockResolvedValue({
        model_info: { 'general.architecture': 'qwen3', 'qwen3.context_length': 40960 },
      }),
    }
    expect(await fetchOllamaModels(base, transport, signal)).toEqual([
      { modelId: 'loaded', type: 'chat', contextWindow: 40960, loaded: true, runtimeContextWindow: 4096 },
      { modelId: 'idle', type: 'chat', contextWindow: 40960, loaded: false },
    ])
  })
  it('leaves load state unknown when running-model discovery is unavailable', async () => {
    const transport = {
      getJson: routes({ models: [{ name: 'model' }] }),
      postJson: vi.fn().mockResolvedValue({ parameters: 'num_ctx 16384' }),
    }
    const [model] = await fetchOllamaModels(base, transport, signal)
    expect(model.loaded).toBeUndefined()
    expect(model.runtimeContextWindow).toBeUndefined()
    expect(model.contextWindow).toBe(16384)
  })
})

describe('fetchOllamaRuntimeContextWindow', () => {
  const postJson = vi.fn()
  it('reads the context of the running instance', async () => {
    const getJson = vi.fn().mockResolvedValue({
      models: [
        { name: 'other', context_length: 8192 },
        { name: 'qwen3:8b', context_length: 4096 },
      ],
    })
    expect(await fetchOllamaRuntimeContextWindow(base, { getJson, postJson }, 'qwen3:8b', signal)).toBe(4096)
    expect(getJson).toHaveBeenCalledWith(`${base}/api/ps`, signal)
  })
  it('is unknown while the model is not loaded or reports no context', async () => {
    const getJson = vi.fn().mockResolvedValue({ models: [{ name: 'qwen3:8b' }] })
    expect(await fetchOllamaRuntimeContextWindow(base, { getJson, postJson }, 'qwen3:8b', signal)).toBeUndefined()
    expect(await fetchOllamaRuntimeContextWindow(base, { getJson, postJson }, 'idle', signal)).toBeUndefined()
  })
  it('rejects an unexpected response', async () => {
    const getJson = vi.fn().mockResolvedValue({ running: [] })
    await expect(fetchOllamaRuntimeContextWindow(base, { getJson, postJson }, 'm', signal)).rejects.toThrow()
  })
})
