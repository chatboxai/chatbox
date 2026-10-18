import { describe, expect, it, vi } from 'vitest'
import { fetchOllamaModels } from './ollama-models'

const base = 'http://localhost:11434'
const signal = new AbortController().signal

describe('Ollama metadata', () => {
  it('reads list metadata without fetching details when all fields are available', async () => {
    const transport = {
      getJson: vi.fn().mockResolvedValue({
        models: [
          {
            name: 'renamed-model',
            capabilities: ['completion', 'tools', 'thinking'],
            details: { context_length: 40960 },
          },
        ],
      }),
      postJson: vi.fn(),
    }
    expect(await fetchOllamaModels(base, transport, signal)).toEqual([
      { modelId: 'renamed-model', type: 'chat', capabilities: ['tool_use', 'reasoning'], contextWindow: 40960 },
    ])
    expect(transport.postJson).not.toHaveBeenCalled()
  })
  it('reads show metadata on older services and uses the declared architecture for context', async () => {
    const transport = {
      getJson: vi.fn().mockResolvedValue({ models: [{ name: 'renamed-vision' }] }),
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
      getJson: vi.fn().mockResolvedValue({ models: [{ name: 'qwen3:0.6b' }] }),
      postJson: vi.fn().mockRejectedValue(new Error('offline')),
    }
    expect(await fetchOllamaModels(base, transport, signal)).toEqual([{ modelId: 'qwen3:0.6b', type: 'chat' }])
  })
  it('preserves an explicit empty list and ignores invalid context metadata', async () => {
    const transport = {
      getJson: vi.fn().mockResolvedValue({ models: [{ name: 'model', capabilities: [] }] }),
      postJson: vi.fn().mockResolvedValue({
        capabilities: ['tools'],
        model_info: { 'general.architecture': 'qwen3', 'qwen3.context_length': -1 },
      }),
    }
    expect(await fetchOllamaModels(base, transport, signal)).toEqual([
      { modelId: 'model', type: 'chat', capabilities: [] },
    ])
  })
})
