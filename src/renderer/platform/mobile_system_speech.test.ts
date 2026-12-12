import { SystemSpeechError } from '@chatbox/core/domain/settings'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const listeners = new Map<string, (event: never) => void>()
  return {
    platform: 'android',
    listeners,
    plugin: {
      getSupportedLocales: vi.fn(async () => ({
        available: true,
        locales: ['en-US', 'zh-CN'],
        installedLocales: ['en-US'],
      })),
      requestAccess: vi.fn(async () => ({ granted: true })),
      start: vi.fn(async (_options: { id: string; locale: string }) => undefined),
      stop: vi.fn(async (_options: { id: string }) => undefined),
      cancel: vi.fn(async (_options: { id: string }) => undefined),
      downloadModel: vi.fn(async () => ({ status: 'scheduled' })),
      openSettings: vi.fn(async () => undefined),
      addListener: vi.fn(async (event: string, listener: (event: never) => void) => {
        listeners.set(event, listener)
        return { remove: async () => void listeners.delete(event) }
      }),
    },
  }
})

vi.mock('@capacitor/core', () => ({
  Capacitor: { getPlatform: () => mocks.platform },
  registerPlugin: () => mocks.plugin,
}))

import { createMobileSystemSpeech, requestRecordingAccess } from './mobile_system_speech'

function emit(event: string, data: Record<string, unknown>) {
  mocks.listeners.get(event)?.(data as never)
}

describe('createMobileSystemSpeech', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.listeners.clear()
    mocks.platform = 'android'
  })

  it('reports the status of the requested language', async () => {
    const speech = createMobileSystemSpeech()
    expect(await speech.getStatus('zh-CN')).toMatchObject({
      engine: 'android-speech-recognizer',
      localeSupported: true,
      assetsInstalled: false,
    })
    expect(await speech.getStatus('en-US')).toMatchObject({ assetsInstalled: true })
  })

  it('downloads and recognizes a language with the tag the recognition service reported', async () => {
    mocks.plugin.getSupportedLocales.mockResolvedValueOnce({
      available: true,
      locales: ['cmn-Hans-CN', 'en-US'],
      installedLocales: ['en-US'],
    })
    const speech = createMobileSystemSpeech()
    expect(await speech.getStatus('zh-CN')).toMatchObject({ localeSupported: true, assetsInstalled: false })

    await speech.prepare?.('zh-CN', vi.fn())
    expect(mocks.plugin.downloadModel).toHaveBeenCalledWith({ locale: 'cmn-Hans-CN' })
    await speech.listen({ locale: 'zh-CN', onPartial: vi.fn(), onLevel: vi.fn(), signal: new AbortController().signal })
    expect(mocks.plugin.start).toHaveBeenCalledWith(expect.objectContaining({ locale: 'cmn-Hans-CN' }))
  })

  it('offers language downloads on Android only', () => {
    expect(createMobileSystemSpeech().prepare).toBeTypeOf('function')
    mocks.platform = 'ios'
    expect(createMobileSystemSpeech().prepare).toBeUndefined()
  })

  it('resolves with the final text of its own session and ignores other sessions', async () => {
    const onPartial = vi.fn()
    const onLevel = vi.fn()
    const session = await createMobileSystemSpeech().listen({
      locale: 'zh-CN',
      onPartial,
      onLevel,
      signal: new AbortController().signal,
    })
    const { id } = mocks.plugin.start.mock.calls[0][0]
    expect(mocks.plugin.start).toHaveBeenCalledWith({ id, locale: 'zh-CN' })

    emit('partial', { id: 'other', text: 'stale' })
    emit('partial', { id, text: '你好' })
    expect(onPartial).toHaveBeenCalledTimes(1)
    expect(onPartial).toHaveBeenCalledWith('你好')
    emit('level', { id: 'other', level: 1 })
    emit('level', { id, level: 0.4 })
    expect(onLevel).toHaveBeenCalledTimes(1)
    expect(onLevel).toHaveBeenCalledWith(0.4)

    session.stop()
    expect(mocks.plugin.stop).toHaveBeenCalledWith({ id })
    emit('end', { id, text: '你好世界' })
    await expect(session.result).resolves.toBe('你好世界')
  })

  it('rejects with the native error code', async () => {
    const session = await createMobileSystemSpeech().listen({
      locale: 'zh-CN',
      onPartial: vi.fn(),
      onLevel: vi.fn(),
      signal: new AbortController().signal,
    })
    const { id } = mocks.plugin.start.mock.calls[0][0]
    emit('error', { id, code: 'unsupported', message: 'Language unavailable' })
    await expect(session.result).rejects.toMatchObject({ code: 'unsupported', text: '' })
  })

  it('keeps the text recognized before a native error', async () => {
    const session = await createMobileSystemSpeech().listen({
      locale: 'zh-CN',
      onPartial: vi.fn(),
      onLevel: vi.fn(),
      signal: new AbortController().signal,
    })
    const { id } = mocks.plugin.start.mock.calls[0][0]
    emit('error', { id, code: 'failed', message: 'Recognition failed', text: '已经识别的文字' })
    await expect(session.result).rejects.toMatchObject({ code: 'failed', text: '已经识别的文字' })
  })

  it('reports a native non-final end with its preserved text', async () => {
    mocks.platform = 'ios'
    const speech = createMobileSystemSpeech()
    expect(speech.keepsUnconfirmedTranscriptInDraft).toBe(true)
    const session = await speech.listen({
      locale: 'zh-CN',
      onPartial: vi.fn(),
      onLevel: vi.fn(),
      signal: new AbortController().signal,
    })
    const { id } = mocks.plugin.start.mock.calls[0][0]
    emit('end', { id, text: '已经识别的文字', isFinal: false })
    await expect(session.result).rejects.toMatchObject({ code: 'timeout', text: '已经识别的文字' })
  })

  it('does not start listening without access', async () => {
    mocks.plugin.requestAccess.mockResolvedValueOnce({ granted: false })
    const error = await createMobileSystemSpeech()
      .listen({ locale: 'zh-CN', onPartial: vi.fn(), onLevel: vi.fn(), signal: new AbortController().signal })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SystemSpeechError)
    expect(error).toMatchObject({ code: 'permission-denied' })
    expect(mocks.plugin.start).not.toHaveBeenCalled()
  })

  it('maps a rejected start to a speech error', async () => {
    mocks.plugin.start.mockRejectedValueOnce(Object.assign(new Error('Not available'), { code: 'unsupported' }))
    await expect(
      createMobileSystemSpeech().listen({
        locale: 'ja-JP',
        onPartial: vi.fn(),
        onLevel: vi.fn(),
        signal: new AbortController().signal,
      })
    ).rejects.toMatchObject({ code: 'unsupported' })
  })

  it('does not start the native recognizer once superseded while access was pending', async () => {
    const controller = new AbortController()
    let grant: (value: { granted: boolean }) => void = () => undefined
    mocks.plugin.requestAccess.mockReturnValueOnce(
      new Promise((resolve) => {
        grant = resolve
      })
    )
    const pending = createMobileSystemSpeech().listen({
      locale: 'zh-CN',
      onPartial: vi.fn(),
      onLevel: vi.fn(),
      signal: controller.signal,
    })
    controller.abort()
    grant({ granted: true })
    const session = await pending
    session.cancel()

    expect(mocks.plugin.start).not.toHaveBeenCalled()
    expect(mocks.listeners.size).toBe(0)
    const { id } = mocks.plugin.cancel.mock.calls[0][0]
    expect(id).toEqual(expect.any(String))
  })

  it('asks for the headset microphone along with the microphone before the web view records', async () => {
    expect(await requestRecordingAccess()).toBe(true)
    expect(mocks.plugin.requestAccess).toHaveBeenCalledWith({ headset: true })

    mocks.plugin.requestAccess.mockResolvedValueOnce({ granted: false })
    expect(await requestRecordingAccess()).toBe(false)
  })

  it('asks for the microphone only before on-device recognition', async () => {
    await createMobileSystemSpeech().listen({
      locale: 'zh-CN',
      onPartial: vi.fn(),
      onLevel: vi.fn(),
      signal: new AbortController().signal,
    })
    expect(mocks.plugin.requestAccess).toHaveBeenCalledWith()
  })
})
