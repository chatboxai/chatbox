import type { Message } from '@shared/types'
import { describe, expect, it } from 'vitest'
import { convertToModelMessages } from './model-message-converter'

const noImage = async () => null

function nativeSearchMessage(): Message {
  return {
    id: 'a1',
    role: 'assistant',
    timestamp: 2,
    contentParts: [
      {
        type: 'tool-call',
        state: 'result',
        toolCallId: 'ws_dco17hjnnopc73ddtlh0',
        toolName: 'web_search',
        args: {},
        result: { action: { type: 'search', query: 'Guangzhou weather' } },
        providerExecuted: true,
        stepIndex: 1,
      },
      { type: 'text', text: '广州现在晴，气温 7℃。', stepIndex: 1 },
    ],
  } as unknown as Message
}

describe('convertToModelMessages with native server-side web_search history', () => {
  it('drops provider-executed web_search parts so replay has no orphan tool results', async () => {
    const messages: Message[] = [
      {
        id: 'u1',
        role: 'user',
        timestamp: 1,
        contentParts: [{ type: 'text', text: '广州现在天气？' }],
      } as unknown as Message,
      nativeSearchMessage(),
      {
        id: 'u2',
        role: 'user',
        timestamp: 3,
        contentParts: [{ type: 'text', text: '明天早上呢？' }],
      } as unknown as Message,
    ]

    const converted = await convertToModelMessages(messages, noImage)
    const serialized = JSON.stringify(converted)

    // The ws_... search id must not appear as a function tool call or tool result.
    expect(serialized).not.toContain('ws_dco17hjnnopc73ddtlh0')
    expect(converted.some((m) => m.role === 'tool')).toBe(false)

    // User turns and assistant's synthesized answer are preserved in order.
    const roles = converted.map((m) => m.role)
    expect(roles).toEqual(['user', 'assistant', 'user'])
  })

  it('keeps client-executed tool calls in the same batch while dropping native web_search', async () => {
    const assistant: Message = {
      id: 'a1',
      role: 'assistant',
      timestamp: 2,
      contentParts: [
        {
          type: 'tool-call',
          state: 'result',
          toolCallId: 'ws_native_1',
          toolName: 'web_search',
          args: {},
          result: { action: { type: 'search', query: 'news' } },
          providerExecuted: true,
          stepIndex: 1,
        },
        {
          type: 'tool-call',
          state: 'result',
          toolCallId: 'call_py_1',
          toolName: 'code_execution',
          args: { code: 'print(2+2)' },
          result: { stdout: '4' },
          providerExecuted: false,
          stepIndex: 1,
        },
      ],
    } as unknown as Message

    const converted = await convertToModelMessages([assistant], noImage)
    const serialized = JSON.stringify(converted)
    expect(serialized).not.toContain('ws_native_1')
    expect(serialized).toContain('call_py_1')
    expect(serialized).toContain('code_execution')
    expect(converted.filter((m) => m.role === 'tool')).toHaveLength(1)
  })
})
