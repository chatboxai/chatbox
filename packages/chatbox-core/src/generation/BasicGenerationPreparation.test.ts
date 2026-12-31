import type { ModelInterface } from '@shared/models/types'
import '@shared/providers/definitions/ollama'
import { type Message, ModelProviderEnum, type Session } from '@shared/types'
import { jsonSchema, type ModelMessage, tool } from 'ai'
import { describe, expect, it, vi } from 'vitest'
import { createDefaultSettings } from '../domain/settings'
import { BasicGenerationPreparation, type BasicGenerationToolPreparation } from './BasicGenerationPreparation'
import type { GenerationPreparationRequest } from './GenerationService'

type TestContext = { host: 'native' }

function createModel(
  options: {
    modelId?: string
    system?: boolean
    vision?: boolean
    apiStyle?: ModelInterface['apiStyle']
    replaySource?: string
  } = {}
): ModelInterface {
  return {
    modelId: options.modelId ?? 'test',
    apiStyle: options.apiStyle ?? 'openai',
    reasoningReplaySource: options.replaySource,
    isSupportSystemMessage: () => options.system !== false,
    isSupportVision: () => options.vision !== false,
  } as unknown as ModelInterface
}

function createRequest(model = createModel()): GenerationPreparationRequest<TestContext> {
  const messages: Message[] = [
    { id: 'system', role: 'system', contentParts: [{ type: 'text', text: 'Original system prompt' }] },
    {
      id: 'user',
      role: 'user',
      contentParts: [
        { type: 'text', text: 'Read both inputs' },
        { type: 'image', storageKey: 'image-key' },
      ],
      files: [{ id: 'file', name: 'notes.txt', fileType: 'text/plain', storageKey: 'file-key' }],
    },
    { id: 'assistant', role: 'assistant', generating: true, contentParts: [] },
  ]
  const session: Session = {
    id: 'session',
    name: 'Session',
    type: 'chat',
    settings: { provider: 'openai', modelId: 'test' },
    messages,
  }
  return {
    session,
    settings: session.settings ?? {},
    globalSettings: createDefaultSettings(),
    config: { uuid: 'native-installation' },
    messages,
    targetMessageIndex: 2,
    model,
    modelContext: { host: 'native' },
    attachments: {
      read: vi.fn((storageKey: string) =>
        Promise.resolve(
          storageKey === 'file-key'
            ? 'persisted attachment text'
            : storageKey === 'image-key'
              ? 'data:image/png;base64,aGVsbG8='
              : null
        )
      ),
    },
    webBrowsing: false,
    agentModeValue: 'off',
    agentModeLocked: false,
    agentModeSupported: false,
    signal: new AbortController().signal,
    preserveLastPromptMessageToolCalls: false,
    lockAgentMode: vi.fn(),
  }
}

describe('BasicGenerationPreparation', () => {
  it('uses shared context building and model conversion for persisted native attachments', async () => {
    const request = createRequest()
    const preparation = new BasicGenerationPreparation<TestContext>()

    const prepared = await preparation.prepare(request)

    expect(prepared.promptMessages).toHaveLength(2)
    expect(JSON.stringify(prepared.promptMessages)).toContain('persisted attachment text')
    expect(JSON.stringify(prepared.coreMessages)).toContain('"image":"aGVsbG8="')
    expect(JSON.stringify(prepared.coreMessages)).toContain('"mediaType":"image/png"')
    expect(request.attachments.read).toHaveBeenCalledWith('file-key')
    expect(request.attachments.read).toHaveBeenCalledWith('image-key')
  })

  it('injects host tool instructions into the system prompt', async () => {
    const preparation = new BasicGenerationPreparation<TestContext>({
      prepareTools: () => Promise.resolve({ tools: {}, instructions: 'Native tool instructions' }),
    })

    const prepared = await preparation.prepare(createRequest())

    expect(prepared.promptMessages[0].role).toBe('system')
    expect(prepared.promptMessages[0].contentParts).toEqual([
      { type: 'text', text: 'Original system prompt\n\nNative tool instructions' },
    ])
  })

  it('coerces system messages for models that do not accept a system role', async () => {
    const prepared = await new BasicGenerationPreparation<TestContext>({
      prepareTools: async () => ({ tools: {}, instructions: 'Saved memory' }),
    }).prepare(createRequest(createModel({ system: false })))

    expect(prepared.promptMessages[0].role).toBe('user')
    expect(prepared.coreMessages[0].role).toBe('user')
    const text = JSON.stringify(prepared.coreMessages[0])
    expect(text.indexOf('Original system prompt')).toBeLessThan(text.indexOf('Saved memory'))
    expect(text.indexOf('Saved memory')).toBeLessThan(text.indexOf('Read both inputs'))
  })

  it.each([false, true])('preserves tool history only when some tools are available (%s)', async (hasTools) => {
    const request = createRequest()
    request.messages.splice(2, 0, {
      id: 'prior-memory-call',
      role: 'assistant',
      contentParts: [
        {
          type: 'tool-call',
          state: 'result',
          toolCallId: 'memory-1',
          toolName: 'save_memory',
          args: { content: 'Prefers Chinese' },
          result: { success: true },
        },
      ],
    })
    request.targetMessageIndex = 3
    const preparation = new BasicGenerationPreparation<TestContext>({
      prepareTools: async (): Promise<BasicGenerationToolPreparation> => ({
        tools: hasTools ? { web_search: tool({ inputSchema: jsonSchema({ type: 'object' }) }) } : {},
      }),
    })

    const prepared = await preparation.prepare(request)

    expect(
      prepared.promptMessages.flatMap((message) => message.contentParts).some((part) => part.type === 'tool-call')
    ).toBe(hasTools)
    expect(JSON.stringify(prepared.coreMessages)).toContain('save_memory')
    expect(JSON.stringify(prepared.coreMessages)).toContain('Prefers Chinese')
    expect(JSON.stringify(prepared.coreMessages).includes('"type":"tool-call"')).toBe(hasTools)
  })
  it.each([
    ['openai-responses', { openai: { itemId: 'rs_0', reasoningEncryptedContent: 'encrypted' } }],
    ['anthropic', { anthropic: { signature: 'signature' } }],
  ] as const)('replays %s signed reasoning metadata on the portable path', async (apiStyle, providerOptions) => {
    const request = createRequest(createModel({ apiStyle, replaySource: 'source-a' }))
    request.messages.splice(2, 0, {
      id: 'prior-answer',
      role: 'assistant',
      contentParts: [
        {
          type: 'reasoning',
          text: '',
          protocolOnly: true,
          providerMetadata: {
            openai: { itemId: 'rs_0', reasoningEncryptedContent: 'encrypted', chatboxReplaySource: 'source-a' },
            anthropic: { signature: 'signature' },
          },
        },
        { type: 'text', text: 'Prior answer' },
      ],
    })
    request.targetMessageIndex = 3

    const prepared = await new BasicGenerationPreparation<TestContext>().prepare(request)

    const reasoning = prepared.coreMessages.flatMap((message) =>
      Array.isArray(message.content) ? message.content.filter((part) => part.type === 'reasoning') : []
    )
    expect(reasoning).toEqual([{ type: 'reasoning', text: '', providerOptions }])
  })
  it.each([
    ['unsigned', { type: 'reasoning', text: 'Legacy unsigned thought' }, { type: 'disabled' }],
    [
      'signed',
      { type: 'reasoning', text: 'Signed thought', providerMetadata: { anthropic: { signature: 'signature-a' } } },
      { type: 'enabled', budgetTokens: 4096 },
    ],
  ] as const)('resumes an Anthropic tool exchange opened by %s thinking', async (_label, reasoningPart, thinking) => {
    const request = createRequest(createModel({ modelId: 'claude-haiku-4-5', apiStyle: 'anthropic' }))
    request.settings = { ...request.settings, provider: ModelProviderEnum.Claude, modelId: 'claude-haiku-4-5' }
    request.providerOptions = { claude: { thinking: { type: 'enabled', budgetTokens: 4096 } } }
    request.messages.splice(2, 0, {
      id: 'resumed-tool-call',
      role: 'assistant',
      contentParts: [
        reasoningPart,
        {
          type: 'tool-call',
          state: 'result',
          toolCallId: 'call-1',
          toolName: 'read_file',
          args: { path: 'input.txt' },
          result: 'File contents',
        },
      ],
    })
    request.targetMessageIndex = 3
    const preparation = new BasicGenerationPreparation<TestContext>({
      prepareTools: async (): Promise<BasicGenerationToolPreparation> => ({
        tools: { read_file: tool({ inputSchema: jsonSchema({ type: 'object' }) }) },
      }),
    })

    const prepared = await preparation.prepare(request)

    expect(prepared.chatOptions.providerOptions?.claude?.thinking).toEqual(thinking)
    const assistant = prepared.coreMessages.find((message) => message.role === 'assistant')
    const reasoning = Array.isArray(assistant?.content)
      ? assistant.content.filter((part) => part.type === 'reasoning')
      : []
    expect(reasoning).toEqual(
      thinking.type === 'disabled'
        ? []
        : [{ type: 'reasoning', text: 'Signed thought', providerOptions: { anthropic: { signature: 'signature-a' } } }]
    )
  })
  it.each([
    [ModelProviderEnum.Ollama, true],
    [ModelProviderEnum.DeepSeek, true],
    [ModelProviderEnum.OpenAI, false],
  ] as const)('replays stored %s plain-text reasoning with a resumed tool exchange: %s', async (provider, replayed) => {
    const request = createRequest()
    request.settings = { ...request.settings, provider }
    request.messages.splice(2, 0, {
      id: 'prior-tool-call',
      role: 'assistant',
      contentParts: [
        { type: 'reasoning', text: 'I need to read the file' },
        {
          type: 'tool-call',
          state: 'result',
          toolCallId: 'call-1',
          toolName: 'read_file',
          args: { path: 'input.txt' },
          result: 'File contents',
        },
      ],
    })
    request.targetMessageIndex = 3
    const preparation = new BasicGenerationPreparation<TestContext>({
      prepareTools: async (): Promise<BasicGenerationToolPreparation> => ({
        tools: { read_file: tool({ inputSchema: jsonSchema({ type: 'object' }) }) },
      }),
    })

    const prepared = await preparation.prepare(request)

    const reasoning = prepared.coreMessages.flatMap((message) =>
      message.role === 'assistant' && Array.isArray(message.content)
        ? message.content.filter((part) => part.type === 'reasoning')
        : []
    )
    expect(reasoning).toEqual(replayed ? [{ type: 'reasoning', text: 'I need to read the file' }] : [])
  })
  it.each([true, false])(
    'keeps a resumed generating message in context only for a continuation (%s)',
    async (resumes) => {
      const request = createRequest()
      request.messages[2] = {
        id: 'assistant',
        role: 'assistant',
        generating: true,
        contentParts: [
          {
            type: 'tool-call',
            state: 'result',
            toolCallId: 'call-1',
            toolName: 'read_file',
            args: { path: 'input.txt' },
            result: 'File contents',
          },
        ],
      }
      request.targetMessageIndex = 3
      request.preserveLastPromptMessageToolCalls = resumes
      const preparation = new BasicGenerationPreparation<TestContext>({
        prepareTools: async (): Promise<BasicGenerationToolPreparation> => ({
          tools: { read_file: tool({ inputSchema: jsonSchema({ type: 'object' }) }) },
        }),
      })

      const prepared = await preparation.prepare(request)

      expect(prepared.promptMessages.map((message) => message.role)).toEqual(
        resumes ? ['system', 'user', 'assistant'] : ['system', 'user']
      )
      expect(JSON.stringify(prepared.coreMessages).includes('"toolCallId":"call-1"')).toBe(resumes)
      expect(request.messages[2].generating).toBe(true)
    }
  )

  it.each([
    ['custom-openai', 'deepseek-v4-pro', true],
    [ModelProviderEnum.ChatboxAI, 'deepseek-v4-flash', true],
    ['opencode-go', 'deepseek-v4-pro', true],
    ['custom-openai', 'grok-4', false],
    ['custom-openai', 'mistral-large-latest', false],
    [ModelProviderEnum.LMStudio, 'qwen3-8b', false],
  ] as const)(
    'replays plain-text reasoning through %s %s only for DeepSeek routes: %s',
    async (provider, modelId, replayed) => {
      const request = createRequest(createModel({ modelId }))
      request.settings = { ...request.settings, provider, modelId }
      insertAssistant(request, [
        { type: 'reasoning', text: 'Prior private reasoning' },
        { type: 'text', text: 'Prior answer' },
      ])

      const prepared = await new BasicGenerationPreparation<TestContext>().prepare(request)

      expect(wireReasoning(prepared.coreMessages)).toEqual(
        replayed ? [{ type: 'reasoning', text: 'Prior private reasoning' }] : []
      )
    }
  )

  it.each([
    [
      'the minting source',
      'source-a',
      [
        {
          type: 'reasoning',
          text: '',
          providerOptions: { openai: { itemId: 'rs_0', reasoningEncryptedContent: 'encrypted' } },
        },
      ],
    ],
    ['another source', 'source-b', []],
  ] as const)('replays Responses encrypted reasoning only to %s', async (_label, replaySource, expected) => {
    const request = createRequest(createModel({ apiStyle: 'openai-responses', replaySource }))
    insertAssistant(request, [
      {
        type: 'reasoning',
        text: '',
        protocolOnly: true,
        providerMetadata: {
          openai: { itemId: 'rs_0', reasoningEncryptedContent: 'encrypted', chatboxReplaySource: 'source-a' },
        },
      },
      { type: 'reasoning', text: '', protocolOnly: true, providerMetadata: { openai: { itemId: 'rs_1' } } },
      { type: 'text', text: 'Prior answer' },
    ])

    const prepared = await new BasicGenerationPreparation<TestContext>().prepare(request)

    expect(wireReasoning(prepared.coreMessages)).toEqual(expected)
  })

  it.each([
    [ModelProviderEnum.VercelAIGateway, 'google/gemini-3.1-pro-preview', 'gateway-signature'],
    [ModelProviderEnum.VercelAIGateway, 'openai/gpt-5.4', undefined],
    ['custom-openai', 'google/gemini-3.1-pro-preview', undefined],
  ] as const)('scopes Vercel Gemini tool signatures on resume via %s %s', async (provider, modelId, expected) => {
    const request = createRequest(createModel({ modelId, apiStyle: 'openai' }))
    request.settings = { ...request.settings, provider, modelId }
    request.preserveLastPromptMessageToolCalls = true
    request.targetMessageIndex = request.messages.length
    const providerMetadata = { google: { thoughtSignature: 'gateway-signature' } }
    request.messages[2].contentParts = [
      { type: 'reasoning', text: 'Plan', providerMetadata: { google: { thoughtSignature: 'reasoning-signature' } } },
      { type: 'text', text: 'Reading files', providerMetadata: { google: { thoughtSignature: 'text-signature' } } },
      {
        type: 'tool-call',
        state: 'result',
        toolCallId: 'a',
        toolName: 'read_file',
        args: {},
        result: 'A',
        providerMetadata,
      },
      { type: 'tool-call', state: 'result', toolCallId: 'b', toolName: 'read_file', args: {}, result: 'B' },
    ]

    const prepared = await new BasicGenerationPreparation<TestContext>({ prepareTools: readFileTools }).prepare(request)
    const parts = prepared.coreMessages.filter((message) => message.role === 'assistant').flatMap(partOptions)

    expect(parts.map((options) => options?.google?.thoughtSignature)).toEqual([undefined, expected, undefined])
    expect(providerMetadata.google.thoughtSignature).toBe('gateway-signature')
  })

  it('replays Gemini thought signatures on parallel calls and text, and bypasses validation for unsigned calls', async () => {
    const request = createRequest(createModel({ modelId: 'gemini-3-pro-preview', apiStyle: 'google' }))
    request.settings = { ...request.settings, provider: ModelProviderEnum.Gemini }
    insertAssistant(request, [
      {
        type: 'tool-call',
        state: 'result',
        toolCallId: 'call-1',
        toolName: 'read_file',
        args: { path: 'a.txt' },
        providerMetadata: { google: { thoughtSignature: 'signature-1' } },
        stepIndex: 0,
        result: 'A',
      },
      {
        type: 'tool-call',
        state: 'result',
        toolCallId: 'call-2',
        toolName: 'read_file',
        args: { path: 'b.txt' },
        stepIndex: 0,
        result: 'B',
      },
      {
        type: 'tool-call',
        state: 'result',
        toolCallId: 'call-3',
        toolName: 'read_file',
        args: { path: 'c.txt' },
        stepIndex: 1,
        result: 'C',
      },
      {
        type: 'text',
        text: 'Done',
        providerMetadata: { google: { thoughtSignature: 'signature-text' } },
        stepIndex: 2,
      },
    ])

    const prepared = await new BasicGenerationPreparation<TestContext>({ prepareTools: readFileTools }).prepare(request)

    const turns = prepared.coreMessages.filter((message) => message.role === 'assistant' || message.role === 'tool')
    expect(turns.map((message) => message.role)).toEqual(['assistant', 'tool', 'assistant', 'tool', 'assistant'])
    expect(partOptions(turns[0])).toEqual([{ google: { thoughtSignature: 'signature-1' } }, undefined])
    expect(partOptions(turns[2])).toEqual([{ google: { thoughtSignature: 'skip_thought_signature_validator' } }])
    expect(partOptions(turns[4])).toEqual([{ google: { thoughtSignature: 'signature-text' } }])
  })

  it.each([
    ['another provider namespace', ModelProviderEnum.Claude, { google: { thoughtSignature: 'gemini-signature' } }],
    ['the Bedrock Converse route', ModelProviderEnum.Bedrock, { anthropic: { signature: 'signature' } }],
  ] as const)(
    'keeps Anthropic-style requests free of reasoning metadata from %s',
    async (_label, provider, metadata) => {
      const request = createRequest(createModel({ modelId: 'claude-haiku-4-5', apiStyle: 'anthropic' }))
      request.settings = { ...request.settings, provider }
      insertAssistant(request, [
        { type: 'reasoning', text: 'Foreign thought', providerMetadata: metadata },
        { type: 'text', text: 'Prior answer' },
      ])

      const prepared = await new BasicGenerationPreparation<TestContext>().prepare(request)

      expect(wireReasoning(prepared.coreMessages)).toEqual([])
    }
  )

  it('keeps thinking on when a resumed multi-step turn opens with signed thinking', async () => {
    const request = claudeResumeRequest('claude-haiku-4-5', [
      { type: 'reasoning', text: 'Signed thought', providerMetadata: { anthropic: { signature: 'signature-a' } } },
      { type: 'tool-call', state: 'result', toolCallId: 'call-1', toolName: 'read_file', args: {}, result: 'A' },
      { type: 'tool-call', state: 'result', toolCallId: 'call-2', toolName: 'read_file', args: {}, result: 'B' },
    ])

    const prepared = await new BasicGenerationPreparation<TestContext>({ prepareTools: readFileTools }).prepare(request)

    expect(prepared.chatOptions.providerOptions).toEqual(request.providerOptions)
    expect(wireReasoning(prepared.coreMessages)).toEqual([
      { type: 'reasoning', text: 'Signed thought', providerOptions: { anthropic: { signature: 'signature-a' } } },
    ])
  })

  it('leaves effort-style Claude thinking untouched on an unsigned resume', async () => {
    const request = claudeResumeRequest('claude-opus-5', [
      { type: 'reasoning', text: 'Legacy unsigned thought' },
      { type: 'tool-call', state: 'result', toolCallId: 'call-1', toolName: 'read_file', args: {}, result: 'A' },
    ])
    request.providerOptions = { claude: { effort: 'high' } }

    const prepared = await new BasicGenerationPreparation<TestContext>({ prepareTools: readFileTools }).prepare(request)

    expect(prepared.chatOptions.providerOptions).toEqual({ claude: { effort: 'high' } })
    expect(wireReasoning(prepared.coreMessages)).toEqual([])
  })

  it('leaves thinking untouched on a fresh user turn after an unsigned tool history', async () => {
    const request = claudeResumeRequest('claude-haiku-4-5', [
      { type: 'reasoning', text: 'Legacy unsigned thought' },
      { type: 'tool-call', state: 'result', toolCallId: 'call-1', toolName: 'read_file', args: {}, result: 'A' },
    ])
    request.messages.splice(3, 0, { id: 'follow-up', role: 'user', contentParts: [{ type: 'text', text: 'Next' }] })
    request.targetMessageIndex = 4

    const prepared = await new BasicGenerationPreparation<TestContext>({ prepareTools: readFileTools }).prepare(request)

    expect(prepared.chatOptions.providerOptions).toEqual(request.providerOptions)
    expect(prepared.coreMessages.at(-1)?.role).toBe('user')
  })
})

function insertAssistant(request: GenerationPreparationRequest<TestContext>, contentParts: Message['contentParts']) {
  request.messages.splice(2, 0, { id: 'prior-assistant', role: 'assistant', contentParts })
  request.targetMessageIndex = 3
}

function claudeResumeRequest(modelId: string, contentParts: Message['contentParts']) {
  const request = createRequest(createModel({ modelId, apiStyle: 'anthropic' }))
  request.settings = { ...request.settings, provider: ModelProviderEnum.Claude, modelId }
  request.providerOptions = { claude: { thinking: { type: 'enabled', budgetTokens: 4096 } } }
  insertAssistant(request, contentParts)
  return request
}

function readFileTools(): Promise<BasicGenerationToolPreparation> {
  return Promise.resolve({ tools: { read_file: tool({ inputSchema: jsonSchema({ type: 'object' }) }) } })
}

function wireReasoning(messages: ModelMessage[]) {
  return messages.flatMap((message) =>
    message.role === 'assistant' && Array.isArray(message.content)
      ? message.content.filter((part) => part.type === 'reasoning')
      : []
  )
}

function partOptions(message: ModelMessage) {
  return Array.isArray(message.content)
    ? message.content.map((part) => ('providerOptions' in part ? part.providerOptions : undefined))
    : []
}
