import { describe, expect, it, vi } from 'vitest'
import { createOllamaNativeChatFetch, toOllamaNativeChatRequest } from './ollama-native-chat-fetch'

const CHAT_URL = 'http://127.0.0.1:11434/v1/chat/completions'

function recordingFetch(response: () => Response) {
  return vi.fn<typeof globalThis.fetch>(async () => response())
}

function sentBody(fetchFunction: ReturnType<typeof recordingFetch>) {
  return JSON.parse(String(fetchFunction.mock.calls[0]?.[1]?.body))
}

async function readSse(response: Response) {
  const text = await response.text()
  return text
    .split('\n\n')
    .filter((frame) => frame.startsWith('data: '))
    .map((frame) => frame.slice('data: '.length))
    .map((data) => (data === '[DONE]' ? data : JSON.parse(data)))
}

describe('toOllamaNativeChatRequest', () => {
  it('maps sampling settings into Ollama options with the context window', () => {
    expect(
      toOllamaNativeChatRequest(
        {
          model: 'qwen3:8b',
          messages: [{ role: 'user', content: 'Hi' }],
          stream: true,
          max_tokens: 4096,
          temperature: 0.3,
          top_p: 0.9,
          seed: 7,
          stop: 'END',
          reasoning_effort: 'none',
          response_format: { type: 'json_object' },
          tools: [{ type: 'function', function: { name: 'lookup', parameters: {} } }],
          tool_choice: 'auto',
          stream_options: { include_usage: true },
        },
        { contextWindow: 32_768 }
      )
    ).toEqual({
      model: 'qwen3:8b',
      messages: [{ role: 'user', content: 'Hi' }],
      stream: true,
      options: { num_ctx: 32_768, num_predict: 4096, temperature: 0.3, top_p: 0.9, seed: 7, stop: ['END'] },
      tools: [{ type: 'function', function: { name: 'lookup', parameters: {} } }],
      think: false,
      format: 'json',
    })
  })

  it('splits text and image parts like the Ollama OpenAI endpoint', () => {
    const request = toOllamaNativeChatRequest({
      model: 'qwen3-vl:8b',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'What is this?' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
          ],
        },
        {
          role: 'tool',
          tool_call_id: 'call-1',
          content: [
            { type: 'text', text: 'a' },
            { type: 'text', text: 'b' },
          ],
        },
      ],
    })

    expect(request.messages).toEqual([
      { role: 'user', content: 'What is this?' },
      { role: 'user', content: '', images: ['AAAA'] },
      { role: 'tool', content: 'ab', tool_call_id: 'call-1' },
    ])
  })
})

describe('createOllamaNativeChatFetch', () => {
  it('translates a streamed Ollama reply into chat completion events', async () => {
    const fetchFunction = recordingFetch(
      () =>
        new Response(
          [
            { model: 'm', created_at: '2026-12-08T00:00:00Z', message: { role: 'assistant', thinking: 'Plan' } },
            {
              model: 'm',
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [{ id: 'call-1', function: { name: 'lookup', arguments: { q: 'x' } } }],
              },
            },
            { model: 'm', message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', eval_count: 3 },
          ]
            .map((line) => JSON.stringify(line))
            .join('\n')
        )
    )
    const wrapped = createOllamaNativeChatFetch(fetchFunction, { contextWindow: 8192 })

    const response = await wrapped(CHAT_URL, {
      method: 'POST',
      body: JSON.stringify({ model: 'm', stream: true, messages: [{ role: 'user', content: 'Hi' }] }),
    })

    expect(fetchFunction.mock.calls[0]?.[0]).toBe('http://127.0.0.1:11434/api/chat')
    expect(sentBody(fetchFunction).options).toEqual({ num_ctx: 8192 })
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    const events = await readSse(response)
    expect(events.map((event) => (event === '[DONE]' ? event : event.choices[0]))).toEqual([
      { index: 0, delta: { role: 'assistant', reasoning: 'Plan' }, finish_reason: null },
      {
        index: 0,
        delta: {
          content: '',
          tool_calls: [
            { index: 0, id: 'call-1', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } },
          ],
        },
        finish_reason: null,
      },
      { index: 0, delta: {}, finish_reason: 'tool_calls' },
      '[DONE]',
    ])
    expect(events[2]).toMatchObject({ usage: { prompt_tokens: 0, completion_tokens: 3, total_tokens: 3 } })
  })

  it('reports an error Ollama sends mid-stream', async () => {
    const wrapped = createOllamaNativeChatFetch(
      recordingFetch(() => new Response('{"error":"model runner has unexpectedly stopped"}\n'))
    )

    const response = await wrapped(CHAT_URL, {
      body: JSON.stringify({ model: 'm', stream: true, messages: [{ role: 'user', content: 'Hi' }] }),
    })

    expect(await readSse(response)).toEqual([{ error: { message: 'model runner has unexpectedly stopped' } }, '[DONE]'])
  })

  it('keeps the query string on the native chat URL', async () => {
    const fetchFunction = recordingFetch(() => Response.json({ model: 'm', message: { content: 'ok' }, done: true }))
    const wrapped = createOllamaNativeChatFetch(fetchFunction)

    await wrapped('http://host/ollama/v1/chat/completions/?token=a', {
      body: JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'Hi' }] }),
    })

    expect(fetchFunction.mock.calls[0]?.[0]).toBe('http://host/ollama/api/chat?token=a')
  })

  it('streams through the original path where the runtime has no TransformStream', async () => {
    vi.stubGlobal('TransformStream', undefined)
    try {
      const fetchFunction = recordingFetch(() => new Response('data: [DONE]\n\n'))
      const body = JSON.stringify({ model: 'm', stream: true, messages: [{ role: 'user', content: 'Hi' }] })

      await createOllamaNativeChatFetch(fetchFunction, { contextWindow: 8192 })(CHAT_URL, { body })

      expect(fetchFunction.mock.calls[0]).toEqual([CHAT_URL, { body }])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('leaves other endpoints and requests it cannot express natively on the original path', async () => {
    const fetchFunction = recordingFetch(() => new Response('{}'))
    const wrapped = createOllamaNativeChatFetch(fetchFunction, { contextWindow: 8192 })
    const remoteImage = JSON.stringify({
      model: 'm',
      messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://example.com/a.png' } }] }],
    })

    await wrapped('http://127.0.0.1:11434/v1/embeddings', { body: '{"model":"m","input":"hi"}' })
    await wrapped(CHAT_URL, { body: remoteImage })

    expect(fetchFunction.mock.calls.map(([input, init]) => [input, init?.body])).toEqual([
      ['http://127.0.0.1:11434/v1/embeddings', '{"model":"m","input":"hi"}'],
      [CHAT_URL, remoteImage],
    ])
  })
})
