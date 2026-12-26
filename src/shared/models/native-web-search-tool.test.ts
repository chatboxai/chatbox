import { describe, expect, it, vi } from 'vitest'
import { settings as getDefaultSettings, newConfigs } from '../defaults'
import { getModel } from '../providers'
import { ModelProviderType, type Settings } from '../types'
import type { ModelDependencies } from '../types/adapters'
import {
  createNativeResponsesWebSearchTool,
  shouldUseNativeResponsesWebSearch,
} from './native-web-search-tool'

describe('shouldUseNativeResponsesWebSearch', () => {
  it('only enables for OpenAI Responses models when both session and setting are on', () => {
    expect(shouldUseNativeResponsesWebSearch('openai-responses', true, true)).toBe(true)
    expect(shouldUseNativeResponsesWebSearch('openai-responses', false, true)).toBe(false)
    expect(shouldUseNativeResponsesWebSearch('openai-responses', true, false)).toBe(false)
    expect(shouldUseNativeResponsesWebSearch('openai', true, true)).toBe(false)
    expect(shouldUseNativeResponsesWebSearch(undefined, true, true)).toBe(false)
  })
})

function makeDeps(sse: string): ModelDependencies {
  return {
    request: {
      apiRequest: vi.fn(async () => new Response(sse, { headers: { 'content-type': 'text/event-stream' } })),
      fetchWithOptions: vi.fn(),
    },
    storage: { saveImage: vi.fn(), getImage: vi.fn() },
    sentry: {
      captureException: vi.fn(),
      withScope: vi.fn((cb: (s: unknown) => unknown) => cb({ setTag: vi.fn(), setExtra: vi.fn() })),
    },
    getRemoteConfig: vi.fn(() => ({})),
    platformType: 'mobile',
  } as unknown as ModelDependencies
}

describe('createNativeResponsesWebSearchTool through chatStream', () => {
  it('sends Responses {"type":"web_search"} (not a function tool) and emits provider-executed results + answer in one turn', async () => {
    const events = [
      { type: 'response.created', response: { id: 'r1', created_at: 1, model: 'k3.2-flash' } },
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: { id: 'ws_1', type: 'web_search_call', status: 'in_progress' },
      },
      { type: 'response.web_search_call.searching', item_id: 'ws_1', output_index: 0 },
      {
        type: 'response.output_item.done',
        output_index: 0,
        item: {
          id: 'ws_1',
          type: 'web_search_call',
          status: 'completed',
          action: {
            type: 'search',
            query: 'Guangzhou weather',
            sources: [{ type: 'url', url: 'https://weather.example/gz', title: 'GZ Weather' }],
          },
        },
      },
      {
        type: 'response.output_item.added',
        output_index: 1,
        item: { id: 'msg_1', type: 'message', status: 'in_progress', role: 'assistant', content: [] },
      },
      { type: 'response.output_text.delta', item_id: 'msg_1', output_index: 1, content_index: 0, delta: '广州今天晴，7℃。' },
      {
        type: 'response.output_item.done',
        output_index: 1,
        item: {
          id: 'msg_1',
          type: 'message',
          status: 'completed',
          role: 'assistant',
          content: [{ type: 'output_text', text: '广州今天晴，7℃。', annotations: [] }],
        },
      },
      {
        type: 'response.completed',
        response: {
          id: 'r1',
          created_at: 1,
          model: 'k3.2-flash',
          status: 'completed',
          output: [],
          usage: { input_tokens: 10, output_tokens: 20 },
        },
      },
    ]
    const sse = `${events.map((e) => `data: ${JSON.stringify(e)}`).join('\n\n')}\n\n`
    const deps = makeDeps(sse)
    const defaults = getDefaultSettings()
    const settings: Settings = {
      ...defaults,
      providers: {
        ...defaults.providers,
        'custom-ws': {
          apiKey: 'relay-key',
          apiHost: 'http://127.0.0.1:3001/v1',
          models: [{ modelId: 'k3.2-flash' }],
        },
      },
      customProviders: [
        { id: 'custom-ws', name: 'My Relay', type: ModelProviderType.OpenAIResponses, isCustom: true },
      ],
    }
    const model = getModel({ provider: 'custom-ws', modelId: 'k3.2-flash', stream: true }, settings, newConfigs(), deps)

    const parts: Array<Record<string, unknown>> = []
    for await (const part of model.chatStream([{ role: 'user', content: '广州今天天气' }], {
      tools: { web_search: createNativeResponsesWebSearchTool() },
      maxSteps: 5,
    })) {
      parts.push(part as unknown as Record<string, unknown>)
    }

    // Exactly one HTTP request: server executed web_search internally, no client follow-up needed.
    expect(deps.request.apiRequest).toHaveBeenCalledTimes(1)
    const request = vi.mocked(deps.request.apiRequest).mock.calls[0]?.[0]
    const body = JSON.parse(String(request?.body))

    // Wire format required by Kimi Coding Plan Responses search:
    // - native {"type":"web_search"} tool (NOT a {"type":"function"} declaration)
    // - input message content using typed input_text parts (plain string content is ignored by Kimi)
    // - store: false
    expect(body.tools).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'web_search' })]))
    expect(body.tools.find((t: { type: string; name?: string }) => t.type === 'function' && t.name === 'web_search')).toBeUndefined()
    expect(body.input[0]).toEqual({ role: 'user', content: [{ type: 'input_text', text: '广州今天天气' }] })
    expect(body.store).toBe(false)

    const toolCall = parts.find((p) => p.type === 'tool-call')
    expect(toolCall).toMatchObject({ toolName: 'web_search', providerExecuted: true })
    const toolResult = parts.find((p) => p.type === 'tool-result')
    expect(toolResult).toMatchObject({
      toolName: 'web_search',
      output: expect.objectContaining({ action: expect.objectContaining({ query: 'Guangzhou weather' }) }),
    })
    const text = parts
      .filter((p) => p.type === 'text-delta')
      .map((p) => String(p.text ?? ''))
      .join('')
    expect(text).toContain('广州今天晴，7℃。')
  })
})
