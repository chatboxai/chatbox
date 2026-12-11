import type { ChatStreamOptions, ModelInterface, ModelStreamPart } from '@shared/models/types'
import { resolveRequestReasoningReplay } from '@shared/utils/reasoning-control'
import type { ModelMessage } from 'ai'
import { describe, expect, it, vi } from 'vitest'
import { generateTerminalSession } from './generation-host'

vi.mock('@shared/utils/reasoning-control', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/utils/reasoning-control')>()
  return { ...actual, resolveRequestReasoningReplay: vi.fn(actual.resolveRequestReasoningReplay) }
})

function model(calls: { messages: ModelMessage[]; options: ChatStreamOptions }[]): ModelInterface {
  return {
    name: 'Mock',
    modelId: 'claude-haiku-4-5',
    apiStyle: 'anthropic',
    isSupportVision: () => false,
    isSupportToolUse: () => true,
    isSupportSystemMessage: () => true,
    normalizeCompletedResponse: (parts) => parts,
    chat: vi.fn(),
    paint: vi.fn(),
    chatStream: async function* (messages, options) {
      calls.push({ messages, options })
      yield { type: 'text-delta', text: 'done' } as ModelStreamPart
      yield { type: 'finish', finishReason: 'stop' } as ModelStreamPart
    },
  }
}

describe('generateTerminalSession reasoning replay', () => {
  it('resolves replay through the shared request entry and applies both of its outputs', async () => {
    const replay = vi.mocked(resolveRequestReasoningReplay)
    replay.mockReturnValueOnce({
      conversion: { preserveReasoning: false, signedReasoningOnly: true, replayNamespaces: ['anthropic'] },
      providerOptions: { claude: { thinking: { type: 'disabled' } } },
    })
    const calls: { messages: ModelMessage[]; options: ChatStreamOptions }[] = []
    const terminalModel = model(calls)

    await generateTerminalSession({
      model: terminalModel,
      instruction: 'Finish the task',
      systemPrompt: 'Terminal system prompt',
      tools: {},
      maxSteps: 3,
      signal: new AbortController().signal,
    })

    expect(replay).toHaveBeenCalledWith({
      provider: undefined,
      model: terminalModel,
      lastPromptMessage: expect.objectContaining({
        role: 'user',
        contentParts: [expect.objectContaining({ type: 'text', text: 'Finish the task' })],
      }),
    })
    expect(calls).toHaveLength(1)
    expect(calls[0].options.providerOptions).toEqual({ claude: { thinking: { type: 'disabled' } } })
    expect(calls[0].messages.map((message) => message.role)).toEqual(['system', 'user'])
  })

  it('leaves a fresh Anthropic terminal turn without provider options', async () => {
    const calls: { messages: ModelMessage[]; options: ChatStreamOptions }[] = []

    await generateTerminalSession({
      model: model(calls),
      instruction: 'Finish the task',
      systemPrompt: 'Terminal system prompt',
      tools: {},
      maxSteps: 3,
      signal: new AbortController().signal,
    })

    expect(calls[0].options.providerOptions).toBeUndefined()
  })
})
