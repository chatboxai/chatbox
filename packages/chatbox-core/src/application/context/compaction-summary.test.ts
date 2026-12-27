import type { CallChatCompletionOptions, ModelInterface } from '@shared/models/types'
import type { Message, ModelProvider, SessionSettings } from '@shared/types'
import type { ModelMessage } from 'ai'
import { describe, expect, it, vi } from 'vitest'
import { createSummaryModel, generateCompactionSummaryWithModel, summaryRequestFits } from './compaction-summary'

function modelWith(options: { supportsSystem?: boolean; supportsVision: boolean }) {
  const chat = vi.fn(async (_messages: ModelMessage[], _options?: CallChatCompletionOptions) => ({
    contentParts: [{ type: 'text' as const, text: 'summary' }],
  }))
  const model = {
    isSupportSystemMessage: () => options.supportsSystem ?? true,
    isSupportVision: () => options.supportsVision,
    chat,
  } as unknown as ModelInterface
  return { chat, model }
}

function userMessageWithImage(storageKey = 'image:stored'): Message {
  return {
    id: 'user-1',
    role: 'user',
    contentParts: [
      { type: 'text', text: 'Please inspect this image.' },
      { type: 'image', storageKey, ocrResult: 'OCR fallback' },
    ],
    files: [{ id: 'file-1', name: 'private.txt', fileType: 'text/plain', storageKey: 'file:stored' }],
    links: [{ id: 'link-1', title: 'Private link', url: 'https://example.com', storageKey: 'link:stored' }],
  }
}

describe('generateCompactionSummaryWithModel', () => {
  it('resolves stored user images for a vision-capable summary without injecting file or link bodies', async () => {
    const { chat, model } = modelWith({ supportsVision: true })
    const resolveImage = vi.fn((storageKey: string) => {
      if (storageKey === 'image:stored') return Promise.resolve('data:image/jpeg;base64,SU1BR0U=')
      if (storageKey === 'file:stored') return Promise.resolve('PRIVATE_FILE_BODY')
      if (storageKey === 'link:stored') return Promise.resolve('PRIVATE_LINK_BODY')
      return Promise.resolve(null)
    })

    await expect(
      generateCompactionSummaryWithModel({
        model,
        messages: [userMessageWithImage()],
        languageName: 'English',
        resolveImage,
      })
    ).resolves.toMatchObject({ success: true, summary: 'summary' })

    expect(resolveImage).toHaveBeenCalledTimes(1)
    expect(resolveImage).toHaveBeenCalledWith('image:stored')
    const modelMessages = chat.mock.calls[0]?.[0]
    expect(modelMessages?.[0]).toMatchObject({
      role: 'user',
      content: expect.arrayContaining([{ type: 'image', image: 'SU1BR0U=', mediaType: 'image/jpeg' }]),
    })
    expect(JSON.stringify(modelMessages)).not.toContain('PRIVATE_FILE_BODY')
    expect(JSON.stringify(modelMessages)).not.toContain('PRIVATE_LINK_BODY')
    expect(JSON.stringify(modelMessages)).not.toContain('file:stored')
    expect(JSON.stringify(modelMessages)).not.toContain('link:stored')
  })

  it('uses OCR text for a non-vision user image without reading its blob', async () => {
    const { chat, model } = modelWith({ supportsVision: false })
    const resolveImage = vi.fn(() => Promise.resolve('data:image/png;base64,SU1BR0U='))

    await generateCompactionSummaryWithModel({
      model,
      messages: [userMessageWithImage()],
      languageName: 'English',
      resolveImage,
    })

    expect(resolveImage).not.toHaveBeenCalled()
    expect(chat.mock.calls[0]?.[0]?.[0]).toMatchObject({
      role: 'user',
      content: expect.arrayContaining([{ type: 'text', text: 'This is an image, OCR Result: \nOCR fallback' }]),
    })
  })

  it('uses available OCR and omits unreadable assistant images for a non-vision model', async () => {
    const { chat, model } = modelWith({ supportsVision: false })
    const resolveImage = vi.fn(() => Promise.resolve('data:image/png;base64,SU1BR0U='))

    await generateCompactionSummaryWithModel({
      model,
      messages: [
        { id: 'user', role: 'user', contentParts: [{ type: 'text', text: 'Create an image' }] },
        {
          id: 'assistant-image',
          role: 'assistant',
          contentParts: [
            { type: 'text', text: 'Generated result' },
            { type: 'image', storageKey: 'assistant:no-ocr' },
            { type: 'image', storageKey: 'assistant:with-ocr', ocrResult: 'Assistant image text' },
          ],
        },
      ],
      languageName: 'English',
      resolveImage,
    })

    expect(resolveImage).not.toHaveBeenCalled()
    expect(chat.mock.calls[0]?.[0]?.[1]).toMatchObject({
      role: 'assistant',
      content: expect.arrayContaining([
        { type: 'text', text: 'Generated result' },
        { type: 'text', text: 'This is an image, OCR Result: \nAssistant image text' },
      ]),
    })
    expect(JSON.stringify(chat.mock.calls[0]?.[0])).not.toContain('"type":"file"')
  })

  it('silently omits missing and unreadable stored images', async () => {
    const { chat, model } = modelWith({ supportsVision: true })
    const resolveImage = vi.fn((storageKey: string) => {
      if (storageKey === 'image:missing') return Promise.resolve(null)
      return Promise.reject(new Error('blob read failed'))
    })

    await expect(
      generateCompactionSummaryWithModel({
        model,
        messages: [userMessageWithImage('image:missing'), userMessageWithImage('image:error')],
        languageName: 'English',
        resolveImage,
      })
    ).resolves.toMatchObject({ success: true, summary: 'summary' })

    const modelMessages = chat.mock.calls[0]?.[0]
    expect(resolveImage.mock.calls.map(([storageKey]) => storageKey)).toEqual(['image:missing', 'image:error'])
    expect(JSON.stringify(modelMessages)).not.toContain('"type":"image"')
  })

  it('normalizes a previous assistant summary into a valid user-first prompt', async () => {
    const { chat, model } = modelWith({ supportsVision: false })

    await generateCompactionSummaryWithModel({
      model,
      messages: [
        { id: 'previous-summary', role: 'assistant', contentParts: [{ type: 'text', text: 'Previous summary' }] },
        { id: 'next-user', role: 'user', contentParts: [{ type: 'text', text: 'Continue' }] },
      ],
      languageName: 'English',
    })

    expect(chat.mock.calls[0]?.[0]?.[0]).toMatchObject({ role: 'user' })
    expect(JSON.stringify(chat.mock.calls[0]?.[0])).toContain('Previous summary')
  })
})

describe('createSummaryModel', () => {
  function create(
    provider: string,
    modelId: string,
    extra: Partial<SessionSettings> = {},
    apiStyle?: string,
    allowanceTokens?: number
  ) {
    const createModel = vi.fn(
      async (settings: SessionSettings) => ({ modelId, apiStyle, settings }) as unknown as ModelInterface
    )
    return {
      createModel,
      result: createSummaryModel(
        { provider: provider as ModelProvider, modelId, ...extra },
        createModel,
        allowanceTokens
      ),
    }
  }

  it.each([
    ['openai', 'gpt-5', { openai: { reasoningEffort: 'minimal', forceReasoning: true } }],
    ['claude', 'claude-sonnet-4-5', { claude: { thinking: { type: 'disabled', budgetTokens: 0 } } }],
    ['gemini', 'gemini-2.5-flash', { google: { thinkingConfig: { thinkingBudget: 0, includeThoughts: false } } }],
    ['deepseek', 'deepseek-v4-flash', { deepseek: { thinking: { type: 'disabled' } } }],
    ['qwen', 'qwen3-32b', { openaiCompatible: { enable_thinking: false } }],
    ['ollama', 'qwen3:8b', { openaiCompatible: { reasoningEffort: 'none' } }],
  ])('turns %s %s reasoning off with the input box off options and caps the reply', async (provider, modelId, off) => {
    const { createModel, result } = create(provider, modelId)
    const { model, providerOptions } = await result
    expect(providerOptions).toEqual(off)
    expect(createModel).toHaveBeenLastCalledWith(expect.objectContaining({ maxTokens: 4096 }))
    expect(model).toBe(await createModel.mock.results.at(-1)?.value)
  })

  it('caps the reply at the summary allowance of the run', async () => {
    const { createModel, result } = create('openai', 'gpt-5', {}, undefined, 1500)
    expect((await result).maxOutputTokens).toBe(1500)
    expect(createModel).toHaveBeenLastCalledWith(expect.objectContaining({ maxTokens: 1500 }))
  })

  it('keeps a smaller user output limit', async () => {
    const { createModel, result } = create('openai', 'gpt-5', { maxTokens: 1024 })
    await result
    expect(createModel).toHaveBeenLastCalledWith(expect.objectContaining({ maxTokens: 1024 }))
  })

  it.each([
    ['openai', 'gpt-4o'],
    ['openai', 'o3'],
    ['claude', 'claude-opus-4-5'],
    ['gemini', 'gemini-2.5-pro'],
    ['gemini', 'gemini-2.0-flash'],
    ['xAI', 'grok-4'],
    ['ollama', 'gpt-oss:20b'],
    ['lm-studio', 'qwen3-8b'],
  ])('sends no reasoning options and keeps the limit for %s %s', async (provider, modelId) => {
    const { createModel, result } = create(provider, modelId, { maxTokens: 32_000 })
    const { providerOptions, maxOutputTokens } = await result
    expect(providerOptions).toBeUndefined()
    expect(maxOutputTokens).toBeUndefined()
    expect(createModel).toHaveBeenCalledTimes(1)
    expect(createModel).toHaveBeenCalledWith(expect.objectContaining({ maxTokens: 32_000 }))
  })

  it('uses the API style of the created model', async () => {
    const { result } = create('chatbox-ai', 'gemini-2.5-flash', {}, 'google')
    expect((await result).providerOptions).toEqual({
      google: { thinkingConfig: { thinkingBudget: 0, includeThoughts: false } },
    })
  })
})

describe('generateCompactionSummaryWithModel request options', () => {
  it('sends the given reasoning options with the summary request', async () => {
    const { chat, model } = modelWith({ supportsVision: false })
    const providerOptions = { openai: { reasoningEffort: 'none' as const } }
    await generateCompactionSummaryWithModel({
      model,
      providerOptions,
      messages: [{ id: 'user', role: 'user', contentParts: [{ type: 'text', text: 'Hi' }] }],
      languageName: 'English',
    })
    expect(chat.mock.calls[0]?.[1]).toMatchObject({ providerOptions })
  })

  it('tells the model the length target of its output cap', async () => {
    const { chat, model } = modelWith({ supportsVision: false })
    await generateCompactionSummaryWithModel({
      model,
      maxOutputTokens: 1228,
      messages: [{ id: 'user', role: 'user', contentParts: [{ type: 'text', text: 'Hi' }] }],
      languageName: 'English',
    })
    expect(JSON.stringify(chat.mock.calls[0]?.[0]?.at(-1))).toContain('cut off at 1228 tokens')
  })
})

describe('summaryRequestFits', () => {
  const messages: Message[] = [
    { id: 'u1', role: 'user', contentParts: [{ type: 'text', text: 'word '.repeat(8_000) }] },
  ]

  it('counts the conversation, the instruction and the reply allowance against the window', () => {
    const request = { messages, languageName: 'English', allowanceTokens: 1_000 }
    expect(summaryRequestFits({ ...request, contextWindow: 8_192 })).toBe(false)
    expect(summaryRequestFits({ ...request, contextWindow: 16_384 })).toBe(true)
    expect(summaryRequestFits({ ...request, contextWindow: 16_384, allowanceTokens: 8_000 })).toBe(false)
  })

  it('treats an unknown window as fitting', () => {
    expect(summaryRequestFits({ messages, languageName: 'English', contextWindow: undefined })).toBe(true)
  })
})
