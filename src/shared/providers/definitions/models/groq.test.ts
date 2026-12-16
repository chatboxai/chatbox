import type { LanguageModelV4CallOptions } from '@ai-sdk/provider'
import type { ModelDependencies } from '@shared/types/adapters'
import { describe, expect, it, vi } from 'vitest'
import Groq from './groq'

class TestGroq extends Groq {
  public exposeChatModel() {
    return this.getChatModel()
  }
}

function createDependencies(): ModelDependencies {
  return {
    request: { apiRequest: vi.fn(), fetchWithOptions: vi.fn() },
    storage: { saveImage: vi.fn(), getImage: vi.fn() },
    sentry: { captureException: vi.fn(), withScope: vi.fn() },
    getRemoteConfig: vi.fn(),
    platformType: 'desktop',
  } as unknown as ModelDependencies
}

describe('Groq', () => {
  it('replays tool-loop reasoning as `reasoning`, never `reasoning_content` (#4041)', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'chat-1',
            object: 'chat.completion',
            created: 1,
            model: 'openai/gpt-oss-120b',
            choices: [{ index: 0, message: { role: 'assistant', content: 'done' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          { headers: { 'content-type': 'application/json' } }
        )
      )
    )
    const model = new TestGroq(
      {
        apiKey: 'test-key',
        model: { modelId: 'openai/gpt-oss-120b', capabilities: ['reasoning', 'tool_use'] },
        customFetch: fetch,
      },
      createDependencies()
    ).exposeChatModel()

    const prompt: LanguageModelV4CallOptions['prompt'] = [
      { role: 'user', content: [{ type: 'text', text: 'Search the news' }] },
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'I should load the browser skill first.' },
          { type: 'tool-call', toolCallId: 'call-1', toolName: 'load_skill', input: { name: 'built-in-browser' } },
        ],
      },
      {
        role: 'tool',
        content: [
          { type: 'tool-result', toolCallId: 'call-1', toolName: 'load_skill', output: { type: 'text', value: 'ok' } },
        ],
      },
    ]
    await model.doGenerate({ prompt })

    const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))
    const assistant = body.messages.find((message: { role: string }) => message.role === 'assistant')
    expect(fetch.mock.calls[0]?.[0]).toBe('https://api.groq.com/openai/v1/chat/completions')
    expect(assistant).not.toHaveProperty('reasoning_content')
    expect(assistant.reasoning).toBe('I should load the browser skill first.')
    expect(assistant.tool_calls).toHaveLength(1)
  })
})
