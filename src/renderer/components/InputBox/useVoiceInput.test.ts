// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const session = {
    result: Promise.resolve(''),
    resolve: (_text: string): void => undefined,
    reject: (_error: Error): void => undefined,
    stop: vi.fn(),
    cancel: vi.fn(),
  }
  return {
    session,
    onPartial: undefined as ((text: string) => void) | undefined,
    onLevel: undefined as ((level: number) => void) | undefined,
    status: { engine: 'sf-speech-recognizer', available: true, localeSupported: true, assetsInstalled: true } as Record<
      string,
      unknown
    >,
    signal: undefined as AbortSignal | undefined,
    transcribe: vi.fn(async () => 'cloud text'),
    chat: vi.fn(async (_messages: unknown, _options: { signal?: AbortSignal }) => ({
      contentParts: [{ type: 'text', text: 'corrected text' }],
    })),
    createModel: vi.fn(),
    settings: { language: 'zh-Hans', voiceInputLanguage: undefined, voiceInputModel: undefined } as Record<
      string,
      unknown
    >,
    toast: vi.fn(),
    startRecording: vi.fn(),
    systemSpeech: {
      kind: 'live' as 'live' | 'file',
      keepsUnconfirmedTranscriptInDraft: false,
      // Used while `kind` is 'file'.
      transcribe: vi.fn(async (_wav: Uint8Array, _options: { locale?: string; signal?: AbortSignal }) => ''),
      getStatus: vi.fn(async () => mocks.status),
      prepare: undefined as undefined | ((locale: string, onProgress: (n: number) => void) => Promise<void>),
      listen: vi.fn(
        async (options: {
          locale: string
          onPartial: (text: string) => void
          onLevel: (level: number) => void
          signal: AbortSignal
        }) => {
          mocks.onPartial = options.onPartial
          mocks.onLevel = options.onLevel
          mocks.signal = options.signal
          session.result = new Promise<string>((resolve, reject) => {
            session.resolve = resolve
            session.reject = reject
          })
          return session
        }
      ),
      openSettings: vi.fn(async () => undefined),
    },
  }
})

vi.mock('@/platform', () => ({ default: { type: 'mobile', systemSpeech: mocks.systemSpeech, openLink: vi.fn() } }))
vi.mock('@/stores/settingsStore', () => ({ settingsStore: { getState: () => mocks.settings } }))
vi.mock('@/stores/toastActions', () => ({ add: mocks.toast }))
vi.mock('@/adapters', () => ({
  createModel: async (settings: unknown) => {
    mocks.createModel(settings)
    return { name: 'Fish Audio', transcribe: mocks.transcribe, chat: mocks.chat }
  },
}))
vi.mock('@chatbox/core/domain/settings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@chatbox/core/domain/settings')>()),
  SEND_TRANSCRIPT_WAIT_MS: 20,
  STOP_TRANSCRIPT_WAIT_MS: 40,
  TRANSCRIPT_CORRECTION_TIMEOUT_MS: 50,
}))
vi.mock('@/packages/voice-input/recorder', () => ({ startRecording: mocks.startRecording }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import { SystemSpeechError } from '@chatbox/core/domain/settings'
import { useVoiceInput } from './useVoiceInput'

let root: Root | undefined
let voice: ReturnType<typeof useVoiceInput>
const onTranscript = vi.fn()

function Harness() {
  voice = useVoiceInput(onTranscript, { provider: 'deepseek', modelId: 'deepseek-chat' })
  return null
}

async function flush(ms = 0) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

async function startListening() {
  await act(async () => voice.toggle())
  await flush()
  expect(voice.phase).toBe('recording')
}

beforeEach(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.clearAllMocks()
  mocks.status = { engine: 'sf-speech-recognizer', available: true, localeSupported: true, assetsInstalled: true }
  mocks.systemSpeech.prepare = undefined
  mocks.systemSpeech.kind = 'live'
  mocks.systemSpeech.keepsUnconfirmedTranscriptInDraft = false
  mocks.settings.voiceInputModel = undefined
  mocks.settings.voiceInputLanguage = undefined
  mocks.settings.voiceInputCorrection = false
  mocks.settings.voiceInputCorrectionPrompt = undefined
  mocks.settings.threadNamingModel = undefined
  mocks.startRecording.mockResolvedValue({ stop: () => new Uint8Array([1]), cancel: vi.fn() })
  root = createRoot(document.createElement('div'))
  await act(async () => root?.render(createElement(Harness)))
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
})

describe('voice input with live system recognition', () => {
  it('shows the recognized text while listening and appends the final text after stopping', async () => {
    await act(async () => voice.toggle())
    await flush()
    expect(mocks.systemSpeech.getStatus).toHaveBeenCalledWith('zh-CN')
    expect(mocks.systemSpeech.listen).toHaveBeenCalledWith(expect.objectContaining({ locale: 'zh-CN' }))
    expect(mocks.startRecording).not.toHaveBeenCalled()
    expect(voice.phase).toBe('recording')

    await act(async () => mocks.onPartial?.('你好'))
    expect(voice.partial).toBe('你好')

    await act(async () => voice.toggle())
    expect(mocks.session.stop).toHaveBeenCalled()
    expect(voice.phase).toBe('transcribing')
    await act(async () => mocks.session.resolve('你好世界'))
    await flush()

    expect(onTranscript).toHaveBeenCalledWith('你好世界', false, undefined)
    expect(voice.phase).toBe('idle')
    expect(voice.partial).toBeUndefined()
  })

  it('keeps waiting for the final text after a stop before anything was recognized', async () => {
    await startListening()
    await act(async () => voice.stop())

    expect(mocks.session.stop).toHaveBeenCalled()
    expect(voice.phase).toBe('transcribing')
    expect(voice.partial).toBe('')
  })

  it('ends a stopped recognition with its partial text when the final text does not arrive in time', async () => {
    await startListening()
    await act(async () => mocks.onPartial?.('你好'))
    await act(async () => voice.toggle())
    await flush(50)

    expect(mocks.session.cancel).toHaveBeenCalled()
    expect(onTranscript).toHaveBeenCalledWith('你好', false, undefined)
    expect(voice.phase).toBe('idle')

    await act(async () => mocks.session.resolve('你好世界'))
    await flush()
    expect(onTranscript).toHaveBeenCalledTimes(1)
  })

  it('reports missing speech when a stopped recognition times out without text', async () => {
    await startListening()
    await act(async () => voice.toggle())
    await flush(50)

    expect(mocks.session.cancel).toHaveBeenCalled()
    expect(onTranscript).not.toHaveBeenCalled()
    expect(mocks.toast).toHaveBeenCalledWith('No speech was recognized.')
    expect(voice.phase).toBe('idle')
  })

  it('does not append text after a cancel', async () => {
    await act(async () => voice.toggle())
    await flush()
    await act(async () => voice.cancel())
    expect(mocks.session.cancel).toHaveBeenCalled()
    await act(async () => mocks.session.resolve('late'))
    await flush()

    expect(onTranscript).not.toHaveBeenCalled()
    expect(voice.phase).toBe('idle')
  })

  it('explains the system settings when iOS has not installed the language', async () => {
    mocks.status = { ...mocks.status, assetsInstalled: false }
    await act(async () => voice.toggle())
    await flush()

    expect(mocks.systemSpeech.listen).not.toHaveBeenCalled()
    expect(voice.phase).toBe('error')
    expect(voice.error?.message).toContain('Settings > General > Keyboard')
    expect(voice.error?.action).toBe('choose-engine')
  })

  it('re-checks an Android language after the download instead of reporting it ready', async () => {
    mocks.status = { ...mocks.status, engine: 'android-speech-recognizer', assetsInstalled: false }
    mocks.systemSpeech.prepare = vi.fn(async () => undefined)
    await act(async () => voice.toggle())
    await flush()
    expect(voice.phase).toBe('needs-assets')

    await act(async () => voice.downloadAssets())
    await flush()
    expect(mocks.systemSpeech.prepare).toHaveBeenCalledWith('zh-CN', expect.any(Function))
    expect(mocks.systemSpeech.getStatus).toHaveBeenCalledTimes(2)
    expect(mocks.toast).toHaveBeenCalledWith(
      'Finish downloading speech recognition for {{language}} in the system, then try voice input again.'
    )
    expect(voice.phase).toBe('idle')
  })

  it('downloads the language the prompt named even if the language setting changes meanwhile', async () => {
    mocks.status = { ...mocks.status, engine: 'android-speech-recognizer', assetsInstalled: false }
    mocks.systemSpeech.prepare = vi.fn(async () => undefined)
    await act(async () => voice.toggle())
    await flush()
    expect(voice.phase).toBe('needs-assets')
    expect(voice.assetsLocale).toBe('zh-CN')

    mocks.settings.voiceInputLanguage = 'en-US'
    await act(async () => voice.downloadAssets())
    await flush()
    expect(mocks.systemSpeech.prepare).toHaveBeenCalledWith('zh-CN', expect.any(Function))
    expect(mocks.systemSpeech.getStatus).toHaveBeenLastCalledWith('zh-CN')
  })

  it('offers the cloud choice instead of uploading when the language is not supported', async () => {
    mocks.status = { ...mocks.status, localeSupported: false, assetsInstalled: false }
    await act(async () => voice.toggle())
    await flush()

    expect(voice.phase).toBe('choose-engine')
    expect(voice.missingLanguage).toBe('简体中文')
    expect(mocks.systemSpeech.listen).not.toHaveBeenCalled()
    expect(mocks.startRecording).not.toHaveBeenCalled()
  })

  it('does not report a download as ready when the follow-up query cannot confirm it', async () => {
    mocks.status = { ...mocks.status, engine: 'android-speech-recognizer', assetsInstalled: false }
    mocks.systemSpeech.prepare = vi.fn(async () => {
      mocks.status = { ...mocks.status, assetsInstalled: true, assetsUnverified: true }
    })
    await act(async () => voice.toggle())
    await flush()
    await act(async () => voice.downloadAssets())
    await flush()

    expect(mocks.toast).toHaveBeenCalledWith(
      'Finish downloading speech recognition for {{language}} in the system, then try voice input again.'
    )
  })

  it('reports a failed language download in the interface language and keeps the system error', async () => {
    mocks.status = { ...mocks.status, engine: 'android-speech-recognizer', assetsInstalled: false }
    mocks.systemSpeech.prepare = vi.fn(async () => {
      throw new Error('transcription.ko asset unavailable after attempted download, final state: Network Error')
    })
    await act(async () => voice.toggle())
    await flush()
    await act(async () => voice.downloadAssets())
    await flush()

    expect(voice.phase).toBe('error')
    expect(voice.error).toEqual({
      message: 'Failed to download speech recognition for {{language}}. Check your network connection and try again.',
      detail: 'transcription.ko asset unavailable after attempted download, final state: Network Error',
    })
  })

  it('aborts a pending start when canceled, so it cannot take over the recognizer', async () => {
    await act(async () => voice.toggle())
    await act(async () => voice.cancel())
    expect(mocks.signal?.aborted).toBe(true)
  })

  it('finishes a cloud recording when the app moves to the background', async () => {
    mocks.settings.voiceInputModel = { provider: 'fish-audio', model: 'fish-audio/transcribe-1' }
    await act(async () => voice.toggle())
    await flush()
    expect(voice.phase).toBe('recording')

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    await act(async () => document.dispatchEvent(new Event('visibilitychange')))
    await flush()
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })

    expect(mocks.transcribe).toHaveBeenCalledTimes(1)
    expect(onTranscript).toHaveBeenCalledWith('cloud text', false, undefined)
  })
})

describe('sending while dictating', () => {
  it('stops recognition and sends the final text', async () => {
    await startListening()
    await act(async () => mocks.onPartial?.('你好'))

    await act(async () => voice.stopAndSend())
    expect(mocks.session.stop).toHaveBeenCalled()
    await act(async () => mocks.session.resolve('你好世界'))
    await flush(30)

    expect(onTranscript).toHaveBeenCalledTimes(1)
    expect(onTranscript).toHaveBeenCalledWith('你好世界', true, undefined)
    expect(mocks.session.cancel).not.toHaveBeenCalled()
    expect(voice.phase).toBe('idle')
  })

  it('sends the latest partial text when the final text does not arrive in time', async () => {
    await startListening()
    await act(async () => mocks.onPartial?.('你好'))

    await act(async () => voice.stopAndSend())
    await flush(30)
    expect(mocks.session.cancel).toHaveBeenCalled()
    expect(onTranscript).toHaveBeenCalledWith('你好', true, undefined)
    expect(voice.phase).toBe('idle')
    expect(voice.partial).toBeUndefined()

    await act(async () => mocks.session.resolve('你好世界'))
    await flush()
    expect(onTranscript).toHaveBeenCalledTimes(1)
  })

  it('sends the partial text when recognition fails while waiting for the final text', async () => {
    await startListening()
    await act(async () => mocks.onPartial?.('你好'))
    await act(async () => voice.stopAndSend())
    await act(async () => mocks.session.reject(new Error('recognizer failed')))
    await flush(30)

    expect(onTranscript).toHaveBeenCalledTimes(1)
    expect(onTranscript).toHaveBeenCalledWith('你好', true, undefined)
    expect(voice.phase).toBe('idle')
    expect(voice.error).toBeUndefined()
  })

  it('sends the text the recognizer reports with its failure while waiting for the final text', async () => {
    await startListening()
    await act(async () => mocks.onPartial?.('你好'))
    await act(async () => voice.stopAndSend())
    await act(async () => mocks.session.reject(new SystemSpeechError('recognizer failed', 'failed', '你好世界')))
    await flush(30)

    expect(onTranscript).toHaveBeenCalledTimes(1)
    expect(onTranscript).toHaveBeenCalledWith('你好世界', true, undefined)
    expect(voice.error).toBeUndefined()
  })

  it('appends the recognized text and reports the failure when sending was not requested', async () => {
    await startListening()
    await act(async () => mocks.onPartial?.('你好'))
    await act(async () => mocks.session.reject(new Error('recognizer failed')))
    await flush()

    expect(onTranscript).toHaveBeenCalledTimes(1)
    expect(onTranscript).toHaveBeenCalledWith('你好', false, undefined)
    expect(voice.phase).toBe('error')
    expect(voice.error).toMatchObject({ message: 'recognizer failed', kept: true })
  })

  it('appends the text the recognizer reports with its failure', async () => {
    await startListening()
    await act(async () => mocks.onPartial?.('你好'))
    await act(async () => mocks.session.reject(new SystemSpeechError('recognizer failed', 'failed', '你好世界')))
    await flush()

    expect(onTranscript).toHaveBeenCalledWith('你好世界', false, undefined)
    expect(voice.phase).toBe('error')
  })

  it('only reports the failure when nothing was recognized', async () => {
    await startListening()
    await act(async () => mocks.session.reject(new Error('recognizer failed')))
    await flush()

    expect(onTranscript).not.toHaveBeenCalled()
    expect(mocks.toast).not.toHaveBeenCalled()
    expect(voice.phase).toBe('error')
    expect(voice.error?.kept).toBe(false)
  })

  it('passes the native input level to the meter and flags a microphone that hears nothing', async () => {
    // `flush` waits on a real timeout; the timer and the clock are faked.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    try {
      await startListening()
      await act(async () => mocks.onLevel?.(0.6))
      expect(voice.levelRef.current).toBe(0.6)

      await act(async () => mocks.onLevel?.(0))
      await act(async () => vi.advanceTimersByTime(2900))
      expect(voice.silent).toBe(false)
      await act(async () => vi.advanceTimersByTime(250))
      expect(voice.silent).toBe(true)

      await act(async () => {
        mocks.onLevel?.(0.3)
        vi.advanceTimersByTime(250)
      })
      expect(voice.silent).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends the draft as it is when nothing was recognized', async () => {
    await startListening()
    await act(async () => voice.stopAndSend())
    await flush(30)

    expect(onTranscript).toHaveBeenCalledWith('', true, undefined)
    expect(mocks.toast).toHaveBeenCalledWith('No speech was recognized.')
  })

  it('uses on-device recognition instead of a Chatbox AI choice saved before a downgrade', async () => {
    mocks.settings.voiceInputModel = { provider: 'chatbox-ai', model: 'chatbox-asr-1' }
    mocks.settings.licenseKey = 'key'
    mocks.settings.licensePlanName = 'Chatbox AI Free'
    try {
      await startListening()
      expect(mocks.systemSpeech.listen).toHaveBeenCalled()
      expect(mocks.startRecording).not.toHaveBeenCalled()
    } finally {
      mocks.settings.licenseKey = undefined
      mocks.settings.licensePlanName = undefined
    }
  })

  it('transcribes a cloud recording before sending it', async () => {
    mocks.settings.voiceInputModel = { provider: 'fish-audio', model: 'fish-audio/transcribe-1' }
    await startListening()
    await act(async () => voice.stopAndSend())
    await flush()

    expect(mocks.transcribe).toHaveBeenCalledTimes(1)
    expect(onTranscript).toHaveBeenCalledWith('cloud text', true, undefined)
  })

  it('does not send a later dictation after a failed transcription', async () => {
    mocks.settings.voiceInputModel = { provider: 'fish-audio', model: 'fish-audio/transcribe-1' }
    mocks.transcribe.mockRejectedValueOnce(new Error('network'))
    await startListening()
    await act(async () => voice.stopAndSend())
    await flush()
    expect(voice.phase).toBe('error')

    await act(async () => voice.retry())
    await flush()
    expect(onTranscript).toHaveBeenCalledWith('cloud text', false, undefined)
  })
})

describe('on-device recognition of a finished recording', () => {
  beforeEach(() => {
    mocks.systemSpeech.kind = 'file'
    mocks.systemSpeech.transcribe.mockReset()
  })

  it('appends the text recognized before a failure, and a retry replaces it with its full text', async () => {
    mocks.systemSpeech.transcribe
      .mockRejectedValueOnce(new SystemSpeechError('decoder failed', 'failed', '第一段。'))
      .mockResolvedValueOnce('第一段。第二段。')
    await startListening()
    await act(async () => voice.toggle())
    await flush()

    expect(onTranscript).toHaveBeenCalledWith('第一段。', false, undefined)
    expect(voice.phase).toBe('error')
    expect(voice.error).toMatchObject({
      message: 'Speech recognition failed. Please try again.',
      detail: 'decoder failed',
    })

    await act(async () => voice.retry())
    await flush()
    expect(mocks.systemSpeech.transcribe).toHaveBeenCalledTimes(2)
    expect(mocks.systemSpeech.transcribe.mock.calls[1][0]).toBe(mocks.systemSpeech.transcribe.mock.calls[0][0])
    expect(onTranscript).toHaveBeenCalledTimes(2)
    expect(onTranscript).toHaveBeenLastCalledWith('第一段。第二段。', false, '第一段。')
  })

  it('replaces the text of a failed attempt as the draft holds it, without its surrounding spaces', async () => {
    mocks.systemSpeech.transcribe
      .mockRejectedValueOnce(new SystemSpeechError('decoder failed', 'failed', ' 第一段。 '))
      .mockResolvedValueOnce('第一段。第二段。')
    await startListening()
    await act(async () => voice.toggle())
    await flush()
    await act(async () => voice.retry())
    await flush()

    expect(onTranscript).toHaveBeenLastCalledWith('第一段。第二段。', false, '第一段。')
  })

  it('replaces the corrected text of a failed attempt when a retry recognizes the recording differently', async () => {
    mocks.settings.voiceInputCorrection = true
    mocks.chat
      .mockResolvedValueOnce({ contentParts: [{ type: 'text', text: '你好，世界。' }] })
      .mockResolvedValueOnce({ contentParts: [{ type: 'text', text: '您好，世界，再见。' }] })
    mocks.systemSpeech.transcribe
      .mockRejectedValueOnce(new SystemSpeechError('decoder failed', 'failed', '你好世界'))
      .mockResolvedValueOnce('您好世界再见')
    await startListening()
    await act(async () => voice.toggle())
    await flush()
    expect(onTranscript).toHaveBeenCalledWith('你好，世界。', false, undefined)

    await act(async () => voice.retry())
    await flush()
    expect(onTranscript).toHaveBeenLastCalledWith('您好，世界，再见。', false, '你好，世界。')
  })

  it('replaces the appended text without reporting missing speech when a retry recognizes the same text', async () => {
    mocks.systemSpeech.transcribe
      .mockRejectedValueOnce(new SystemSpeechError('decoder failed', 'failed', '第一段。'))
      .mockResolvedValueOnce('第一段。')
    await startListening()
    await act(async () => voice.toggle())
    await flush()
    await act(async () => voice.retry())
    await flush()

    expect(onTranscript).toHaveBeenLastCalledWith('第一段。', false, '第一段。')
    expect(mocks.toast).not.toHaveBeenCalledWith('No speech was recognized.')
    expect(voice.phase).toBe('idle')
    expect(voice.error).toBeUndefined()
  })

  it('still sends when a retry asked to send recognizes only the appended text', async () => {
    let finishRetry: (text: string) => void = () => undefined
    mocks.systemSpeech.transcribe
      .mockRejectedValueOnce(new SystemSpeechError('decoder failed', 'failed', '第一段。'))
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            finishRetry = resolve
          })
      )
    await startListening()
    await act(async () => voice.toggle())
    await flush()
    await act(async () => voice.retry())
    await act(async () => voice.stopAndSend())
    await act(async () => finishRetry('第一段。'))
    await flush()

    expect(onTranscript).toHaveBeenCalledTimes(2)
    expect(onTranscript).toHaveBeenLastCalledWith('第一段。', true, '第一段。')
    expect(mocks.toast).not.toHaveBeenCalledWith('No speech was recognized.')
    expect(voice.phase).toBe('idle')
  })

  it('replaces the appended text when a retry fails after recognizing more', async () => {
    mocks.systemSpeech.transcribe
      .mockRejectedValueOnce(new SystemSpeechError('decoder failed', 'failed', '第一段。'))
      .mockRejectedValueOnce(new SystemSpeechError('decoder failed', 'failed', '第一段。第二段。'))
    await startListening()
    await act(async () => voice.toggle())
    await flush()
    await act(async () => voice.retry())
    await flush()

    expect(onTranscript).toHaveBeenCalledTimes(2)
    expect(onTranscript).toHaveBeenLastCalledWith('第一段。第二段。', false, '第一段。')
    expect(voice.phase).toBe('error')
  })

  it('does not append the same text again when a retry fails at the same point', async () => {
    mocks.systemSpeech.transcribe.mockRejectedValue(new SystemSpeechError('decoder failed', 'failed', '第一段。'))
    await startListening()
    await act(async () => voice.toggle())
    await flush()
    await act(async () => voice.retry())
    await flush()

    expect(onTranscript).toHaveBeenCalledTimes(1)
    expect(voice.phase).toBe('error')
  })

  it("keeps a failed attempt's text when a retry fails having recognized less", async () => {
    mocks.systemSpeech.transcribe
      .mockRejectedValueOnce(new SystemSpeechError('decoder failed', 'failed', '第一段。第二段。'))
      .mockRejectedValueOnce(new SystemSpeechError('decoder failed', 'failed', '第一段。'))
    await startListening()
    await act(async () => voice.toggle())
    await flush()
    await act(async () => voice.retry())
    await flush()

    expect(onTranscript).toHaveBeenCalledTimes(1)
    expect(voice.phase).toBe('error')
  })

  it('appends the chunks recognized before a cancel, as recognized', async () => {
    mocks.settings.voiceInputCorrection = true
    mocks.systemSpeech.transcribe.mockImplementationOnce(
      (_wav, options) =>
        new Promise((_resolve, reject) => {
          options.signal?.addEventListener('abort', () =>
            reject(new SystemSpeechError('Speech recognition was canceled', 'failed', '第一段。'))
          )
        })
    )
    await startListening()
    await act(async () => voice.toggle())
    expect(voice.phase).toBe('transcribing')
    await act(async () => voice.cancel())
    await flush()

    expect(onTranscript).toHaveBeenCalledWith('第一段。', false, undefined)
    expect(mocks.chat).not.toHaveBeenCalled()
    expect(voice.phase).toBe('idle')
    expect(voice.error).toBeUndefined()
  })
})

describe('unmounting during a dictation', () => {
  it('delivers a transcription that finishes after unmount', async () => {
    mocks.systemSpeech.kind = 'file'
    let finish: (text: string) => void = () => undefined
    let signal: AbortSignal | undefined
    mocks.systemSpeech.transcribe.mockImplementationOnce(
      (_wav, options) =>
        new Promise<string>((resolve) => {
          signal = options.signal
          finish = resolve
        })
    )
    await startListening()
    await act(async () => voice.toggle())
    await act(async () => root?.unmount())
    root = undefined
    await act(async () => finish('识别结果'))
    await flush()

    expect(signal?.aborted).toBe(false)
    expect(onTranscript).toHaveBeenCalledWith('识别结果', false, undefined)
  })

  it('delivers the transcript as recognized when unmounting during the correction', async () => {
    mocks.settings.voiceInputCorrection = true
    mocks.chat.mockImplementationOnce(() => new Promise(() => undefined))
    await startListening()
    await act(async () => voice.toggle())
    await act(async () => mocks.session.resolve('你好世界'))
    await flush()
    expect(voice.phase).toBe('correcting')

    await act(async () => root?.unmount())
    root = undefined
    await flush()
    expect(onTranscript).toHaveBeenCalledTimes(1)
    expect(onTranscript).toHaveBeenCalledWith('你好世界', false, undefined)
  })

  it('delivers the text of a live recognition', async () => {
    await startListening()
    await act(async () => mocks.onPartial?.('你好'))
    await act(async () => root?.unmount())
    root = undefined

    expect(mocks.session.cancel).toHaveBeenCalled()
    expect(onTranscript).toHaveBeenCalledWith('你好', false)
  })
})

describe('transcript correction', () => {
  describe.each(['stop', 'stopAndSend'] as const)('iOS recognition with %s', (action) => {
    beforeEach(async () => {
      mocks.systemSpeech.keepsUnconfirmedTranscriptInDraft = true
      mocks.settings.voiceInputCorrection = true
      await act(async () => root?.render(createElement(Harness)))
    })

    it('uses the final text after an empty interim event', async () => {
      await startListening()
      await act(async () => mocks.onPartial?.('你好'))
      await act(async () => mocks.onPartial?.(' '))
      expect(voice.partial).toBe('你好')
      await act(async () => voice[action]())
      await act(async () => mocks.session.resolve('你好世界'))
      await flush()
      expect(mocks.chat.mock.calls[0]?.[0]).toContainEqual({
        role: 'user',
        content: '<transcript>\n你好世界\n</transcript>',
      })
      expect(onTranscript).toHaveBeenCalledExactlyOnceWith('corrected text', action === 'stopAndSend', undefined)
    })

    it.each(['empty result', 'late result', 'incomplete native end'])('keeps the draft on %s', async (ending) => {
      await startListening()
      await act(async () => mocks.onPartial?.('你好'))
      await act(async () => voice[action]())
      if (ending === 'empty result') {
        await act(async () => mocks.session.resolve(''))
      } else if (ending === 'incomplete native end') {
        await act(async () => mocks.session.reject(new SystemSpeechError('Incomplete', 'timeout', '你好')))
      } else {
        await flush(50)
        await act(async () => mocks.session.resolve('你好世界'))
      }
      await flush()
      expect(mocks.chat).not.toHaveBeenCalled()
      expect(onTranscript).toHaveBeenCalledExactlyOnceWith('你好', false, undefined)
      expect(voice.error).toMatchObject({ kept: true })
    })
    it('reports missing speech when the final text is late and nothing was recognized', async () => {
      await startListening()
      await act(async () => voice[action]())
      await flush(50)
      expect(mocks.session.cancel).toHaveBeenCalled()
      expect(mocks.toast).toHaveBeenCalledWith('No speech was recognized.')
      expect(voice.error).toBeUndefined()
      expect(voice.phase).toBe('idle')
    })
  })

  it('corrects the transcript with the fast model before appending it', async () => {
    mocks.settings.voiceInputCorrection = true
    mocks.settings.threadNamingModel = { provider: 'openai', model: 'gpt-4.1-mini' }
    let finish: () => void = () => undefined
    mocks.chat.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ contentParts: [{ type: 'text', text: '你好，世界。' }] })
        })
    )
    await startListening()
    await act(async () => voice.toggle())
    await act(async () => mocks.session.resolve('你好世界'))
    await flush()

    expect(voice.phase).toBe('correcting')
    expect(mocks.createModel).toHaveBeenCalledWith({ provider: 'openai', modelId: 'gpt-4.1-mini' })
    await act(async () => finish())
    await flush()
    expect(onTranscript).toHaveBeenCalledWith('你好，世界。', false, undefined)
    expect(voice.phase).toBe('idle')
  })

  it('corrects with the saved correction prompt', async () => {
    mocks.settings.voiceInputCorrection = true
    mocks.settings.voiceInputCorrectionPrompt = 'Fix product names.'
    mocks.settings.threadNamingModel = { provider: 'openai', model: 'gpt-4.1-mini' }
    await startListening()
    await act(async () => voice.toggle())
    await act(async () => mocks.session.resolve('chat box'))
    await flush()

    expect(mocks.chat.mock.calls[0]?.[0]).toEqual([
      { role: 'system', content: 'Fix product names.' },
      { role: 'user', content: '<transcript>\nchat box\n</transcript>' },
    ])
  })

  it('uses the chat model without a fast model and keeps the transcript when correction fails', async () => {
    mocks.settings.voiceInputCorrection = true
    mocks.chat.mockRejectedValueOnce(new Error('401'))
    await startListening()
    await act(async () => voice.toggle())
    await act(async () => mocks.session.resolve('你好世界'))
    await flush()

    expect(mocks.createModel).toHaveBeenCalledWith({ provider: 'deepseek', modelId: 'deepseek-chat' })
    expect(onTranscript).toHaveBeenCalledWith('你好世界', false, undefined)
  })

  it('leaves the transcript alone while correction is off', async () => {
    await startListening()
    await act(async () => voice.toggle())
    await act(async () => mocks.session.resolve('你好世界'))
    await flush()

    expect(mocks.chat).not.toHaveBeenCalled()
    expect(onTranscript).toHaveBeenCalledWith('你好世界', false, undefined)
  })

  it('sends the transcript as recognized when the correction is not ready in time', async () => {
    mocks.settings.voiceInputCorrection = true
    let requestSignal: AbortSignal | undefined
    mocks.chat.mockImplementationOnce((_messages, options) => {
      requestSignal = options.signal
      return new Promise(() => undefined)
    })
    await startListening()
    await act(async () => voice.toggle())
    await act(async () => mocks.session.resolve('你好世界'))
    await flush()
    expect(voice.phase).toBe('correcting')

    await act(async () => voice.stopAndSend())
    await flush(30)
    expect(onTranscript).toHaveBeenCalledTimes(1)
    expect(onTranscript).toHaveBeenCalledWith('你好世界', true, undefined)
    expect(requestSignal?.aborted).toBe(true)
    expect(mocks.toast).toHaveBeenCalledTimes(1)
    expect(mocks.toast).toHaveBeenCalledWith('Correction timed out. The original transcript was kept.')
    await flush(80)
    expect(mocks.toast).toHaveBeenCalledTimes(1)
  })

  it('says the correction timed out when sending before the correction starts', async () => {
    mocks.settings.voiceInputCorrection = true
    mocks.chat.mockImplementationOnce(() => new Promise(() => undefined))
    await startListening()
    await act(async () => voice.stopAndSend())
    await act(async () => mocks.session.resolve('你好世界'))
    await flush()
    expect(voice.phase).toBe('correcting')

    await flush(80)
    expect(onTranscript).toHaveBeenCalledTimes(1)
    expect(onTranscript).toHaveBeenCalledWith('你好世界', true, undefined)
    expect(mocks.toast).toHaveBeenCalledTimes(1)
    expect(mocks.toast).toHaveBeenCalledWith('Correction timed out. The original transcript was kept.')
  })

  it('keeps the transcript and says so when the correction times out', async () => {
    mocks.settings.voiceInputCorrection = true
    mocks.chat.mockImplementationOnce(() => new Promise(() => undefined))
    await startListening()
    await act(async () => voice.toggle())
    await act(async () => mocks.session.resolve('你好世界'))
    await flush()
    expect(voice.phase).toBe('correcting')

    await flush(80)
    expect(onTranscript).toHaveBeenCalledWith('你好世界', false, undefined)
    expect(mocks.toast).toHaveBeenCalledWith('Correction timed out. The original transcript was kept.')
    expect(voice.phase).toBe('idle')
  })

  it('appends the transcript as recognized when the correction is skipped', async () => {
    mocks.settings.voiceInputCorrection = true
    mocks.chat.mockImplementationOnce(() => new Promise(() => undefined))
    await startListening()
    await act(async () => voice.toggle())
    await act(async () => mocks.session.resolve('你好世界'))
    await flush()

    await act(async () => voice.cancel())
    await flush(80)
    expect(onTranscript).toHaveBeenCalledTimes(1)
    expect(onTranscript).toHaveBeenCalledWith('你好世界', false, undefined)
    expect(voice.phase).toBe('idle')
    expect(mocks.toast).not.toHaveBeenCalled()
  })
})
