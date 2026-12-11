import { describe, expect, it, vi } from 'vitest'
import { mergeSettingsWithDefaults } from './merge-settings'
import {
  correctTranscript,
  resolveTranscriptCorrectionInstructions,
  resolveTranscriptCorrectionModel,
  TRANSCRIPT_CORRECTION_INSTRUCTIONS,
} from './voice-correction'

const FAST = { provider: 'openai', model: 'gpt-4.1-mini' }
const CHAT = { provider: 'deepseek', modelId: 'deepseek-chat' }

function replying(text: string, finishReason: string | undefined = 'stop') {
  return { chat: vi.fn(async () => ({ contentParts: [{ type: 'text' as const, text }], finishReason })) }
}

describe('resolveTranscriptCorrectionModel', () => {
  it('is off by default and keeps a saved choice', () => {
    expect(mergeSettingsWithDefaults({}).voiceInputCorrection).toBe(false)
    expect(mergeSettingsWithDefaults({ voiceInputCorrection: true }).voiceInputCorrection).toBe(true)
    expect(resolveTranscriptCorrectionModel(mergeSettingsWithDefaults({ threadNamingModel: FAST }), CHAT)).toBe(
      undefined
    )
    expect(resolveTranscriptCorrectionModel({ voiceInputCorrection: false, threadNamingModel: FAST }, CHAT)).toBe(
      undefined
    )
  })

  it('prefers the fast model over the chat model', () => {
    expect(resolveTranscriptCorrectionModel({ voiceInputCorrection: true, threadNamingModel: FAST }, CHAT)).toEqual({
      provider: 'openai',
      modelId: 'gpt-4.1-mini',
    })
  })

  it('falls back to the chat model and skips correction without either', () => {
    expect(resolveTranscriptCorrectionModel({ voiceInputCorrection: true }, CHAT)).toEqual(CHAT)
    expect(resolveTranscriptCorrectionModel({ voiceInputCorrection: true }, { provider: 'openai' })).toBeUndefined()
    expect(resolveTranscriptCorrectionModel({ voiceInputCorrection: true })).toBeUndefined()
  })
})

describe('resolveTranscriptCorrectionInstructions', () => {
  it('uses the saved prompt, and the default prompt when none is saved or it is blank', () => {
    expect(resolveTranscriptCorrectionInstructions({ voiceInputCorrectionPrompt: 'Fix product names.' })).toBe(
      'Fix product names.'
    )
    expect(resolveTranscriptCorrectionInstructions({})).toBe(TRANSCRIPT_CORRECTION_INSTRUCTIONS)
    expect(resolveTranscriptCorrectionInstructions({ voiceInputCorrectionPrompt: '  \n' })).toBe(
      TRANSCRIPT_CORRECTION_INSTRUCTIONS
    )
  })

  it('keeps a saved prompt through settings validation', () => {
    expect(
      mergeSettingsWithDefaults({ voiceInputCorrectionPrompt: 'Fix product names.' }).voiceInputCorrectionPrompt
    ).toBe('Fix product names.')
  })
})

describe('correctTranscript', () => {
  const options = () => ({ signal: new AbortController().signal, timeoutMs: 1000 })

  it('sends the instructions as the system message and only the transcript as the user message', async () => {
    const model = replying('  今天天气很好。\n')
    await expect(correctTranscript('今天天汽很好', () => model, options())).resolves.toBe('今天天气很好。')
    expect(model.chat).toHaveBeenCalledWith(
      [
        { role: 'system', content: TRANSCRIPT_CORRECTION_INSTRUCTIONS },
        { role: 'user', content: '<transcript>\n今天天汽很好\n</transcript>' },
      ],
      { signal: expect.any(AbortSignal) }
    )
  })

  it('sends the given instructions as the system message', async () => {
    const model = replying('Chatbox')
    await correctTranscript('chat box', () => model, { ...options(), instructions: 'Fix product names.' })
    expect(model.chat).toHaveBeenCalledWith(
      [
        { role: 'system', content: 'Fix product names.' },
        { role: 'user', content: '<transcript>\nchat box\n</transcript>' },
      ],
      { signal: expect.any(AbortSignal) }
    )
  })

  it('removes transcript tags the model copied into its answer', async () => {
    await expect(
      correctTranscript('今天天汽很好', () => replying('<transcript>\n今天天气很好。\n</transcript>'), options())
    ).resolves.toBe('今天天气很好。')
  })

  it('keeps the transcript when the model cannot be created, fails or returns nothing', async () => {
    await expect(correctTranscript('hello', () => Promise.reject(new Error('no key')), options())).resolves.toBe(
      'hello'
    )
    const failing = { chat: vi.fn(() => Promise.reject(new Error('401'))) }
    await expect(correctTranscript('hello', () => failing, options())).resolves.toBe('hello')
    await expect(correctTranscript('hello', () => replying('   '), options())).resolves.toBe('hello')
  })

  it('keeps the transcript when the response does not finish with stop, whatever its length', async () => {
    const transcript = '今天天汽很好，我们去公园散步吧'
    for (const finishReason of ['length', 'content-filter', 'error', 'other']) {
      await expect(
        correctTranscript(transcript, () => replying('今天天气很好，我们去公园散步吧', finishReason), options())
      ).resolves.toBe(transcript)
    }
  })

  it('accepts a correction that finishes with stop, or whose model reports no finish reason', async () => {
    await expect(correctTranscript('hello', () => replying('Hello.', 'stop'), options())).resolves.toBe('Hello.')
    await expect(correctTranscript('hello', () => replying('Hello.', undefined), options())).resolves.toBe('Hello.')
  })

  it('accepts a complete correction even when it is much shorter than the transcript', async () => {
    await expect(correctTranscript('嗯嗯嗯，那个，就是，好的好的', () => replying('好的。'), options())).resolves.toBe(
      '好的。'
    )
  })

  it('keeps the transcript and aborts the request when the model takes too long', async () => {
    let requestSignal: AbortSignal | undefined
    const model = {
      chat: vi.fn((_messages: unknown, chatOptions: { signal?: AbortSignal }) => {
        requestSignal = chatOptions.signal
        return new Promise<never>(() => undefined)
      }),
    }
    const onTimeout = vi.fn()
    await expect(
      correctTranscript('hello', () => model, { signal: new AbortController().signal, timeoutMs: 10, onTimeout })
    ).resolves.toBe('hello')
    expect(requestSignal?.aborted).toBe(true)
    expect(onTimeout).toHaveBeenCalledTimes(1)
  })

  it('reports a timeout only when the time limit ends the correction', async () => {
    const onTimeout = vi.fn()
    await correctTranscript('hello', () => replying('Hello.'), { ...options(), onTimeout })
    await correctTranscript('hello', () => Promise.reject(new Error('no key')), { ...options(), onTimeout })
    const controller = new AbortController()
    const pending = { chat: vi.fn(() => new Promise<never>(() => undefined)) }
    const corrected = correctTranscript('hello', () => pending, {
      signal: controller.signal,
      timeoutMs: 60_000,
      onTimeout,
    })
    controller.abort()
    await corrected
    expect(onTimeout).not.toHaveBeenCalled()
  })

  it('returns the transcript when the timeout notification throws', async () => {
    let requestSignal: AbortSignal | undefined
    const model = {
      chat: vi.fn((_messages, options: { signal?: AbortSignal }) => {
        requestSignal = options.signal
        return new Promise<never>(() => undefined)
      }),
    }
    const onTimeout = vi.fn(() => {
      throw new Error('notification failed')
    })
    await expect(
      correctTranscript('hello', () => model, { signal: new AbortController().signal, timeoutMs: 10, onTimeout })
    ).resolves.toBe('hello')
    expect(requestSignal?.aborted).toBe(true)
    expect(onTimeout).toHaveBeenCalledTimes(1)
  })

  it('treats the deadline signal as a timeout and reports it once', async () => {
    const onTimeout = vi.fn()
    const deadline = new AbortController()
    const pending = { chat: vi.fn(() => new Promise<never>(() => undefined)) }
    const corrected = correctTranscript('hello', () => pending, {
      signal: new AbortController().signal,
      timeoutMs: 60_000,
      onTimeout,
      deadline: deadline.signal,
    })
    deadline.abort()
    await expect(corrected).resolves.toBe('hello')
    expect(onTimeout).toHaveBeenCalledTimes(1)

    const late = new AbortController()
    await correctTranscript('hello', () => replying('Hello.'), { ...options(), onTimeout, deadline: late.signal })
    late.abort()
    expect(onTimeout).toHaveBeenCalledTimes(1)
  })

  it('keeps the transcript as soon as the caller aborts, including before it starts', async () => {
    const controller = new AbortController()
    const pending = { chat: vi.fn(() => new Promise<never>(() => undefined)) }
    const corrected = correctTranscript('hello', () => pending, { signal: controller.signal, timeoutMs: 60_000 })
    controller.abort()
    await expect(corrected).resolves.toBe('hello')

    const createModel = vi.fn(() => pending)
    await expect(
      correctTranscript('hello', createModel, { signal: controller.signal, timeoutMs: 60_000 })
    ).resolves.toBe('hello')
    expect(createModel).not.toHaveBeenCalled()
  })
})
