import { generateText } from 'ai'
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

class ChatOllama extends Ollama {
  public exposeChatModel() {
    return this.getChatModel()
  }
}

function ndjson(lines: unknown[]) {
  return new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(''), {
    headers: { 'content-type': 'application/x-ndjson' },
  })
}

function createRecordingChatOllama(contextWindow: number | undefined, response: () => Response) {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = []
  const model = new ChatOllama(
    {
      ollamaHost: 'http://127.0.0.1:11434',
      model: { modelId: 'qwen3-vl:8b', type: 'chat', contextWindow },
      maxOutputTokens: 1_000_000,
      stream: true,
      customFetch: (input, init) => {
        requests.push({ url: String(input), body: JSON.parse(String(init?.body)) })
        return Promise.resolve(response())
      },
    },
    createDependencies()
  )
  return { model, requests }
}

describe('Ollama chat requests', () => {
  it('runs the model with its context window and the session output limit', async () => {
    const { model, requests } = createRecordingChatOllama(262_144, () =>
      ndjson([
        { model: 'qwen3-vl:8b', created_at: '2026-12-08T00:00:00Z', message: { role: 'assistant', thinking: 'Plan' } },
        { model: 'qwen3-vl:8b', message: { role: 'assistant', content: 'Long answer' } },
        {
          model: 'qwen3-vl:8b',
          message: { role: 'assistant', content: '' },
          done: true,
          done_reason: 'stop',
          prompt_eval_count: 12,
          eval_count: 34,
        },
      ])
    )

    const result = await model.chat([{ role: 'user', content: 'Convert the PDF' }], {})

    expect(result.contentParts).toEqual([
      expect.objectContaining({ type: 'reasoning', text: 'Plan' }),
      expect.objectContaining({ type: 'text', text: 'Long answer' }),
    ])
    expect(result.finishReason).toBe('stop')
    expect(result.usage).toMatchObject({ inputTokens: 12, outputTokens: 34 })
    expect(requests[0]?.url).toBe('http://127.0.0.1:11434/api/chat')
    expect(requests[0]?.body).toMatchObject({
      model: 'qwen3-vl:8b',
      stream: true,
      options: { num_ctx: 262_144, num_predict: 1_000_000 },
    })
  })

  it('reports a reply Ollama cut at its length limit', async () => {
    const { model } = createRecordingChatOllama(8192, () =>
      ndjson([
        { model: 'qwen3-vl:8b', message: { role: 'assistant', content: 'Partial' } },
        { model: 'qwen3-vl:8b', message: { role: 'assistant', content: '' }, done: true, done_reason: 'length' },
      ])
    )

    const result = await model.chat([{ role: 'user', content: 'Convert the PDF' }], {})

    expect(result.contentParts).toEqual([expect.objectContaining({ type: 'text', text: 'Partial' })])
    expect(result.finishReason).toBe('length')
  })

  it("leaves the context to Ollama when the model's window is unknown", async () => {
    const { model, requests } = createRecordingChatOllama(undefined, () =>
      ndjson([{ model: 'qwen3-vl:8b', message: { role: 'assistant', content: 'Hi' }, done: true, done_reason: 'stop' }])
    )

    await model.chat([{ role: 'user', content: 'Hello' }], {})

    expect(requests[0]?.body.options).toEqual({ num_predict: 1_000_000 })
  })

  it('surfaces an Ollama error message', async () => {
    const { model } = createRecordingChatOllama(8192, () =>
      Response.json({ error: 'model requires more system memory' }, { status: 400 })
    )

    await expect(generateText({ model: model.exposeChatModel(), prompt: 'Hello' })).rejects.toThrow(
      'model requires more system memory'
    )
  })
})
