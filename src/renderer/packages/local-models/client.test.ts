import { ModelProviderEnum } from '@shared/types'
import { describe, expect, it, vi } from 'vitest'
import { fetchLocalServiceSnapshot, type LocalServiceTransport, looksLikeEmbeddingModel } from './client'

type Routes = Record<string, unknown | Error>

function transport(routes: Routes): LocalServiceTransport & { calls: string[] } {
  const calls: string[] = []
  const respond = (key: string): Promise<unknown> => {
    calls.push(key)
    if (!(key in routes)) return Promise.reject(new Error(`HTTP 404 ${key}`))
    const value = routes[key]
    return value instanceof Error ? Promise.reject(value) : Promise.resolve(value)
  }
  return {
    calls,
    getJson: (url) => respond(`GET ${url}`),
    postJson: (url, body) => respond(`POST ${url} ${JSON.stringify(body)}`),
  }
}

describe('fetchLocalServiceSnapshot · Ollama', () => {
  const base = 'http://127.0.0.1:11434'

  it('reads models, sizes, load state and embedding capability', async () => {
    const t = transport({
      [`GET ${base}/api/tags`]: {
        models: [
          { name: 'qwen3:8b', size: 5_200_000_000, details: { family: 'qwen3' } },
          { name: 'nomic-embed-text:latest', size: 274_000_000, details: { family: 'nomic-bert' } },
        ],
      },
      [`GET ${base}/api/ps`]: { models: [{ name: 'qwen3:8b' }] },
      [`POST ${base}/api/show {"model":"qwen3:8b"}`]: { capabilities: ['completion', 'tools'] },
      [`POST ${base}/api/show {"model":"nomic-embed-text:latest"}`]: { capabilities: ['embedding'] },
    })

    const snapshot = await fetchLocalServiceSnapshot(ModelProviderEnum.Ollama, `${base}/v1`, t)

    expect(snapshot).toEqual({
      status: 'connected',
      models: [
        { modelId: 'qwen3:8b', kind: 'chat', capabilities: ['tool_use'], sizeBytes: 5_200_000_000, loaded: true },
        {
          modelId: 'nomic-embed-text:latest',
          kind: 'embedding',
          capabilities: [],
          sizeBytes: 274_000_000,
          loaded: false,
        },
      ],
    })
  })

  it('leaves load state unknown and guesses the kind when optional endpoints fail', async () => {
    const t = transport({
      [`GET ${base}/api/tags`]: {
        models: [{ name: 'bge-m3', size: 1_200_000_000, details: { families: ['bert'] } }, { name: 'gemma3:4b' }],
      },
    })

    const snapshot = await fetchLocalServiceSnapshot(ModelProviderEnum.Ollama, base, t)

    expect(snapshot).toEqual({
      status: 'connected',
      models: [
        { modelId: 'bge-m3', kind: 'embedding', sizeBytes: 1_200_000_000, loaded: undefined },
        { modelId: 'gemma3:4b', kind: 'chat', sizeBytes: undefined, loaded: undefined },
      ],
    })
  })

  it('reports the service as unreachable when the model list fails', async () => {
    const snapshot = await fetchLocalServiceSnapshot(
      ModelProviderEnum.Ollama,
      base,
      transport({ [`GET ${base}/api/tags`]: new Error('ECONNREFUSED') })
    )
    expect(snapshot).toEqual({ status: 'unreachable' })
  })

  it('treats an unexpected response shape as unreachable', async () => {
    const snapshot = await fetchLocalServiceSnapshot(
      ModelProviderEnum.Ollama,
      base,
      transport({ [`GET ${base}/api/tags`]: { unexpected: true } })
    )
    expect(snapshot).toEqual({ status: 'unreachable' })
  })

  it('reads running models once and keeps the running context apart from the model context window', async () => {
    const t = transport({
      [`GET ${base}/api/tags`]: { models: [{ name: 'qwen3:8b' }] },
      [`GET ${base}/api/ps`]: { models: [{ name: 'qwen3:8b', context_length: 4096 }] },
      [`POST ${base}/api/show {"model":"qwen3:8b"}`]: {
        model_info: { 'general.architecture': 'qwen3', 'qwen3.context_length': 40960 },
      },
    })

    const snapshot = await fetchLocalServiceSnapshot(ModelProviderEnum.Ollama, base, t)

    expect(snapshot).toEqual({
      status: 'connected',
      models: [{ modelId: 'qwen3:8b', kind: 'chat', contextWindow: 40960, loaded: true, runtimeContextWindow: 4096 }],
    })
    expect(t.calls.filter((call) => call === `GET ${base}/api/ps`)).toHaveLength(1)
  })
})

describe('fetchLocalServiceSnapshot · LM Studio', () => {
  const base = 'http://192.168.1.20:1234'

  it('uses the REST API for model type and load state', async () => {
    const t = transport({
      [`GET ${base}/api/v0/models`]: {
        data: [
          {
            id: 'qwen3-32b',
            type: 'llm',
            state: 'loaded',
            max_context_length: 40960,
            capabilities: ['tool_use'],
          },
          { id: 'gemma-3-12b', type: 'vlm', state: 'not-loaded', max_context_length: 131072 },
          { id: 'text-embedding-nomic-embed-text-v1.5', type: 'embeddings', state: 'not-loaded' },
        ],
      },
    })

    const snapshot = await fetchLocalServiceSnapshot(ModelProviderEnum.LMStudio, base, t)

    expect(snapshot).toEqual({
      status: 'connected',
      models: [
        { modelId: 'qwen3-32b', kind: 'chat', capabilities: ['tool_use'], contextWindow: 40960, loaded: true },
        { modelId: 'gemma-3-12b', kind: 'chat', capabilities: ['vision'], contextWindow: 131072, loaded: false },
        { modelId: 'text-embedding-nomic-embed-text-v1.5', kind: 'embedding', loaded: false },
      ],
    })
  })

  it('falls back to the OpenAI-compatible list without load state', async () => {
    const t = transport({
      [`GET ${base}/v1/models`]: { data: [{ id: 'gpt-oss-20b' }, { id: 'text-embedding-bge-m3' }] },
    })

    const snapshot = await fetchLocalServiceSnapshot(ModelProviderEnum.LMStudio, base, t)

    expect(snapshot).toEqual({
      status: 'connected',
      models: [
        { modelId: 'gpt-oss-20b', kind: 'chat' },
        { modelId: 'text-embedding-bge-m3', kind: 'embedding' },
      ],
    })
  })

  it('reports the service as unreachable when both lists fail', async () => {
    const snapshot = await fetchLocalServiceSnapshot(ModelProviderEnum.LMStudio, base, transport({}))
    expect(snapshot).toEqual({ status: 'unreachable' })
  })
})

describe('fetchLocalServiceSnapshot · timeout', () => {
  it('gives up after the timeout', async () => {
    vi.useFakeTimers()
    try {
      const hanging: LocalServiceTransport = {
        getJson: (_url, signal) =>
          new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))),
        postJson: () => Promise.reject(new Error('unused')),
      }
      const pending = fetchLocalServiceSnapshot(ModelProviderEnum.Ollama, 'http://127.0.0.1:11434', hanging, 1000)
      await vi.advanceTimersByTimeAsync(1000)
      await expect(pending).resolves.toEqual({ status: 'unreachable' })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('looksLikeEmbeddingModel', () => {
  it('recognises common embedding model names and BERT families', () => {
    expect(looksLikeEmbeddingModel('mxbai-embed-large')).toBe(true)
    expect(looksLikeEmbeddingModel('bge-m3', ['bert'])).toBe(true)
    expect(looksLikeEmbeddingModel('llama3.2')).toBe(false)
  })
})
