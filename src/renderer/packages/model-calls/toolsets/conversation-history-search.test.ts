import { createDeepSeek } from '@ai-sdk/deepseek'
import { CompactionService } from '@chatbox/core/application/context'
import { createDefaultSettings } from '@chatbox/core/domain/settings'
import type { InMemorySessionRepository } from '@chatbox/core/testing'
import { selectContextMessages } from '@shared/context'
import type { Message } from '@shared/types'
import { generateText, stepCountIs } from 'ai'
import { describe, expect, it, vi } from 'vitest'
import { getCompactionContext } from '@/packages/context-management/compaction-context'
import { buildConversationHistorySearchTool, buildReadConversationToolOutput } from './conversation-history-search'

const state = vi.hoisted(() => ({
  sessions: undefined as InMemorySessionRepository | undefined,
  readBlob: vi.fn<(key: string) => Promise<string | null>>(),
  readCapture: vi.fn<(path: string, toolCallId: string) => Promise<string | null>>(),
  hasCaptureReader: true,
}))

vi.mock('@/adapters/CurrentBlobStorage', () => ({ currentBlobStorage: { get: state.readBlob } }))
vi.mock('@/platform', () => ({
  default: {
    get readCommandOutputCapture() {
      return state.hasCaptureReader ? state.readCapture : undefined
    },
  },
}))

vi.mock('@/app/renderer-application', async () => {
  const { InMemorySessionRepository } = await import('@chatbox/core/testing')
  state.sessions = new InMemorySessionRepository()
  return { rendererApplication: { sessions: state.sessions } }
})

function message(id: string, role: Message['role'], text: string): Message {
  return { id, timestamp: 1, role, contentParts: [{ type: 'text', text }] }
}

describe('search_conversation_history', () => {
  it('recalls an older selected topic while excluding the query, system prompts and other chats', async () => {
    if (!state.sessions) throw new Error('Missing session repository')
    await state.sessions.seedSession({
      id: 'current',
      name: 'Moonstone',
      type: 'chat',
      messages: [
        message('system', 'system', 'Moonstone system prompt'),
        message('later', 'assistant', 'The blue teapot is made of ceramic.'),
        message('question', 'user', 'Where did we leave the Moonstone?'),
      ],
      threads: [
        {
          id: 'old-topic',
          name: 'Earlier topic',
          createdAt: 1,
          messages: [message('old-answer', 'assistant', 'We left the Moonstone in the blue teapot.')],
        },
      ],
    })
    await state.sessions.seedSession({
      id: 'other',
      name: 'Another chat',
      type: 'chat',
      messages: [message('other-secret', 'user', 'Moonstone and the codeword is starlight.')],
    })

    const tool = buildConversationHistorySearchTool('current', 'question')
    const call = { toolCallId: 'recall', messages: [], context: undefined }
    await expect(tool.execute?.({ query: ' moonstone ' }, call)).resolves.toEqual({
      matches: [{ messageId: 'old-answer', excerpt: 'We left the Moonstone in the blue teapot.' }],
    })
    await expect(tool.execute?.({ query: 'moonstone blue teapot' }, call)).resolves.toEqual({
      matches: [{ messageId: 'old-answer', excerpt: 'We left the Moonstone in the blue teapot.' }],
    })
    await expect(tool.execute?.({ query: 'moonstone ceramic' }, call)).resolves.toEqual({ matches: [] })
    await expect(tool.execute?.({ query: 'starlight' }, call)).resolves.toEqual({ matches: [] })
    await expect(tool.execute?.({ query: '  ' }, call)).resolves.toMatchObject({ error: expect.any(String) })
  })

  it('returns at most five bounded excerpts and propagates cancellation', async () => {
    if (!state.sessions) throw new Error('Missing session repository')
    await state.sessions.seedSession({
      id: 'long-chat',
      name: 'Long chat',
      type: 'chat',
      messages: Array.from({ length: 105 }, (_, index) =>
        message(`line-${index}`, 'user', index < 8 ? `${'a'.repeat(500)} needle ${'b'.repeat(500)}` : 'Ordinary turn')
      ),
    })

    const tool = buildConversationHistorySearchTool('long-chat')
    const call = { toolCallId: 'recall', messages: [], context: undefined }
    const result = await tool.execute?.({ query: 'needle' }, call)
    expect(result?.matches).toHaveLength(5)
    for (const match of result.matches) {
      expect(match.excerpt).toContain('needle')
      expect(match.excerpt.length).toBeLessThanOrEqual(322)
    }

    const canceled = new Error('Canceled search')
    await expect(
      tool.execute?.({ query: 'needle' }, { ...call, abortSignal: AbortSignal.abort(canceled) })
    ).rejects.toBe(canceled)
  })

  it('finds and reads exact tool output after committing four compactions in a long session', async () => {
    if (!state.sessions) throw new Error('Missing session repository')
    const sessionId = 'compacted-tools'
    const log = `${'older log line\n'.repeat(500)}\nProcessed exactly 137 objects.\n${'later log line\n'.repeat(500)}`
    const blobKey = `tool-result:${sessionId}:large-tool`
    const original: Message = {
      id: 'first-command',
      role: 'assistant',
      contentParts: [
        { type: 'text', text: 'The audit ran.' },
        {
          type: 'tool-call',
          toolName: 'user_exec',
          toolCallId: 'short-tool',
          state: 'error',
          args: { command: 'audit' },
          result: { error: 'E_ACCESS_DENIED' },
        },
        {
          type: 'tool-call',
          toolName: 'user_exec',
          toolCallId: 'large-tool',
          state: 'result',
          args: { command: 'audit --count' },
          result: 'preview only',
          resultStorageKey: blobKey,
        },
        {
          type: 'tool-call',
          toolName: 'user_exec',
          toolCallId: 'expired-capture',
          state: 'result',
          args: { command: 'audit --old' },
          result: { stdout: 'preview of expired capture', outputFile: 'expired-capture.txt' },
        },
      ],
    }
    const repository = state.sessions
    const boundaries = Array.from({ length: 4 }, (_, index) =>
      message(`boundary-${index}`, 'assistant', 'Ready for follow-up.')
    )
    const messages = [
      message('first-user', 'user', 'Run the audit.'),
      original,
      ...boundaries.flatMap((boundary) => [
        ...Array.from({ length: 40 }, (_, index) =>
          message(
            `${boundary.id}-turn-${index}`,
            index % 2 ? 'assistant' : 'user',
            `Synthetic audit background for turn ${index}. `.repeat(45)
          )
        ),
        boundary,
      ]),
      ...Array.from({ length: 60 }, (_, index) => message(`recent-${index}`, 'user', 'Later work')),
    ]
    await repository.seedSession({ id: sessionId, name: 'Audit', type: 'chat', messages })
    const settings = { ...createDefaultSettings(), defaultChatModel: { provider: 'openai', model: 'gpt-4.1' } }
    let summaryNumber = 0
    const compaction = new CompactionService({
      sessions: {
        getSessionHeader: repository.getSessionHeader,
        getSessionContextSource: repository.getSessionContextSource,
        getSessionSettings: async () => ({ provider: 'openai', modelId: 'gpt-4.1' }),
        async commitSessionCompaction(id, operation) {
          const { delta } = await repository.executeSessionCommand(id, { type: 'structure', operation })
          return { applied: delta.structureResult?.applied === true, revision: delta.revision }
        },
      },
      settings: { getSettings: () => settings },
      policy: { measure: async () => null, getBudget: () => null, getCompactionContext },
      summaries: { generate: async () => ({ success: true, summary: 'The old audit was completed.' }) },
      createId: () => `audit-summary-${++summaryNumber}`,
    })
    for (const boundary of boundaries) {
      await expect(
        compaction.run(sessionId, { kind: 'targeted', targetMessageId: boundary.id })
      ).resolves.toMatchObject({
        status: 'compacted',
        coverage: { boundaryMessageId: boundary.id },
      })
    }
    const persisted = repository.inspectSession(sessionId)
    if (!persisted) throw new Error('Missing compacted session')
    expect(persisted.compactionPoints).toHaveLength(4)
    expect(persisted.messages).toHaveLength(messages.length + 4)
    const selected = selectContextMessages(persisted.messages, { compactionPoints: persisted.compactionPoints })
    expect(selected[0]?.id).toBe('audit-summary-4')
    expect(selected.map(({ id }) => id)).not.toContain(original.id)
    state.readBlob.mockImplementation(async (key) => (key === blobKey ? log : null))
    state.readCapture.mockResolvedValue(null)

    const search = buildConversationHistorySearchTool(sessionId)
    const read = buildReadConversationToolOutput(sessionId)
    const call = { toolCallId: 'recall-tools', messages: [], context: undefined }
    await expect(search.execute?.({ query: 'audit ran' }, call)).resolves.toMatchObject({
      matches: [{ messageId: original.id }],
    })
    await expect(search.execute?.({ query: 'E_ACCESS_DENIED', scope: 'tools' }, call)).resolves.toMatchObject({
      matches: [{ messageId: original.id, toolCallId: 'short-tool' }],
    })
    const commandMatches = await search.execute?.({ query: 'audit', scope: 'tools' }, call)
    expect(commandMatches.matches.map(({ toolCallId }: { toolCallId: string }) => toolCallId)).toEqual([
      'short-tool',
      'large-tool',
      'expired-capture',
    ])
    await expect(search.execute?.({ query: 'processed objects' }, call)).resolves.toEqual({ matches: [] })
    const result = await search.execute?.({ query: 'processed objects', scope: 'tools' }, call)
    expect(result.matches).toHaveLength(1)
    const hit = result.matches[0]
    expect(hit).toMatchObject({ messageId: original.id, toolCallId: 'large-tool', outputOffset: expect.any(Number) })
    expect(hit.excerpt).toContain('137 objects')
    await expect(
      read.execute?.({ messageId: hit.messageId, toolCallId: hit.toolCallId, offset: hit.outputOffset }, call)
    ).resolves.toMatchObject({
      status: 'stored',
      output: expect.stringContaining('137 objects'),
      nextOffset: expect.any(Number),
    })
    await expect(
      read.execute?.({ messageId: original.id, toolCallId: 'expired-capture' }, call)
    ).resolves.toMatchObject({
      status: 'preview',
      output: expect.stringContaining('preview of expired capture'),
    })
    await expect(
      buildReadConversationToolOutput('other').execute?.({ messageId: original.id, toolCallId: hit.toolCallId }, call)
    ).resolves.toMatchObject({ error: expect.any(String) })
  })

  it('reads tool results without desktop APIs or the newer WebView abort method', async () => {
    if (!state.sessions) throw new Error('Missing session repository')
    const sessionId = 'non-desktop-tool-history'
    const blobKey = `tool-result:${sessionId}:stored-result`
    await state.sessions.seedSession({
      id: sessionId,
      name: 'Shared platform',
      type: 'chat',
      messages: [
        {
          id: 'platform-command',
          role: 'assistant',
          contentParts: [
            {
              type: 'tool-call',
              toolName: 'user_exec',
              toolCallId: 'stored-result',
              state: 'result',
              result: 'short preview',
              resultStorageKey: blobKey,
            },
            {
              type: 'tool-call',
              toolName: 'user_exec',
              toolCallId: 'desktop-only',
              state: 'result',
              result: { stdout: 'local preview', outputFile: 'desktop-only.txt' },
            },
          ],
        },
      ],
    })
    const call = { toolCallId: 'platform-recall', messages: [], context: undefined }
    const controller = new AbortController()
    Object.defineProperty(controller.signal, 'throwIfAborted', { value: undefined })
    state.hasCaptureReader = false
    state.readBlob.mockResolvedValueOnce('Saved output on this platform')
    const tool = buildReadConversationToolOutput(sessionId)
    try {
      await expect(
        tool.execute?.(
          { messageId: 'platform-command', toolCallId: 'stored-result' },
          {
            ...call,
            abortSignal: controller.signal,
          }
        )
      ).resolves.toMatchObject({ status: 'stored', output: 'Saved output on this platform' })
      await expect(
        tool.execute?.(
          { messageId: 'platform-command', toolCallId: 'desktop-only' },
          {
            ...call,
            abortSignal: controller.signal,
          }
        )
      ).resolves.toMatchObject({ status: 'preview', output: expect.stringContaining('local preview') })
      const canceled = new Error('Canceled on an older WebView')
      controller.abort(canceled)
      await expect(
        tool.execute?.(
          { messageId: 'platform-command', toolCallId: 'stored-result' },
          {
            ...call,
            abortSignal: controller.signal,
          }
        )
      ).rejects.toBe(canceled)
    } finally {
      state.hasCaptureReader = true
    }
  })

  it('sends the recalled excerpt only in the tool response to DeepSeek', async () => {
    if (!state.sessions) throw new Error('Missing session repository')
    const fact = 'We planted the jasmine behind the lighthouse.'
    const question = 'Where did we plant the jasmine?'
    await state.sessions.seedSession({
      id: 'wire-test',
      name: 'Garden chat',
      type: 'chat',
      messages: [message('fact', 'assistant', fact), message('question', 'user', question)],
    })
    const fetch = vi.fn<typeof globalThis.fetch>()
    fetch.mockResolvedValueOnce(
      Response.json({
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              tool_calls: [
                {
                  id: 'recall',
                  type: 'function',
                  function: { name: 'search_conversation_history', arguments: '{"query":"jasmine"}' },
                },
              ],
            },
          },
        ],
      })
    )
    fetch.mockResolvedValueOnce(
      Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: fact } }] })
    )

    const result = await generateText({
      model: createDeepSeek({ apiKey: 'test-key', fetch }).chat('deepseek-v4-flash'),
      tools: { search_conversation_history: buildConversationHistorySearchTool('wire-test', 'question') },
      prompt: question,
      stopWhen: stepCountIs(2),
    })

    expect(result.text).toBe(fact)
    expect(fetch).toHaveBeenCalledTimes(2)
    const firstRequestBody = String(fetch.mock.calls[0][1]?.body)
    expect(firstRequestBody).not.toContain(fact)
    expect(JSON.parse(firstRequestBody).tools).toEqual([
      expect.objectContaining({
        function: expect.objectContaining({
          name: 'search_conversation_history',
          description: expect.stringContaining('The search scope excludes saved memories.'),
        }),
      }),
    ])
    const secondRequest = JSON.parse(String(fetch.mock.calls[1][1]?.body))
    expect(secondRequest.messages.at(-1)).toMatchObject({ role: 'tool', content: expect.stringContaining(fact) })
  })
})
