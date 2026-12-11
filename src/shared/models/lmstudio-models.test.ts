import { describe, expect, it, vi } from 'vitest'
import { fetchLMStudioModels } from './lmstudio-models'

const base = 'http://localhost:1234'
const signal = new AbortController().signal

function transportFor(body: unknown) {
  return { getJson: vi.fn().mockResolvedValue(body), postJson: vi.fn() }
}

describe('LM Studio metadata', () => {
  it('reads context length, vision and tool use from the REST API', async () => {
    const transport = transportFor({
      data: [
        { id: 'qwen3-32b', type: 'llm', state: 'loaded', max_context_length: 40960, capabilities: ['tool_use'] },
        { id: 'gemma-3-12b', type: 'vlm', state: 'not-loaded', max_context_length: 131072 },
      ],
    })
    expect(await fetchLMStudioModels(base, transport, signal)).toEqual([
      { modelId: 'qwen3-32b', type: 'chat', capabilities: ['tool_use'], contextWindow: 40960, loaded: true },
      { modelId: 'gemma-3-12b', type: 'chat', capabilities: ['vision'], contextWindow: 131072, loaded: false },
    ])
    expect(transport.getJson).toHaveBeenCalledWith(`${base}/api/v0/models`, signal)
  })

  it('marks embedding models without chat capabilities', async () => {
    const transport = transportFor({
      data: [{ id: 'text-embedding-bge-m3', type: 'embeddings', max_context_length: 8192, capabilities: [] }],
    })
    expect(await fetchLMStudioModels(base, transport, signal)).toEqual([
      { modelId: 'text-embedding-bge-m3', type: 'embedding', contextWindow: 8192 },
    ])
  })

  it('keeps capabilities unknown when the server reports none and an explicit empty list as known', async () => {
    const transport = transportFor({
      data: [
        { id: 'unknown-llm', type: 'llm' },
        { id: 'plain-llm', type: 'llm', capabilities: [] },
        { id: 'bad-context', type: 'llm', max_context_length: -1, capabilities: 'tool_use' },
      ],
    })
    expect(await fetchLMStudioModels(base, transport, signal)).toEqual([
      { modelId: 'unknown-llm', type: 'chat' },
      { modelId: 'plain-llm', type: 'chat', capabilities: [] },
      { modelId: 'bad-context', type: 'chat' },
    ])
  })

  it('rejects a response that is not a model list', async () => {
    await expect(fetchLMStudioModels(base, transportFor({ error: 'nope' }), signal)).rejects.toThrow()
  })
})
