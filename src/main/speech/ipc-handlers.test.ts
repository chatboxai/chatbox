import { beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
const download = vi.hoisted(() => vi.fn())
const runtimeInstalled = vi.hoisted(() => vi.fn(() => true))
const transcribe = vi.hoisted(() => vi.fn())
const qwen3AsrPlatform = vi.hoisted(() => vi.fn(() => true))
const runSpeechHelper = vi.hoisted(() => vi.fn())

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler) },
  systemPreferences: {},
}))
vi.mock('../main-fetch', () => ({ desktopSessionFetch: vi.fn() }))
vi.mock('../util', () => ({ getLogger: () => ({ error: vi.fn() }) }))
vi.mock('./helper', async (importOriginal) => ({
  SpeechHelperError: (await importOriginal<typeof import('./helper')>()).SpeechHelperError,
  getSpeechHelperPath: () => '/helper',
  runSpeechHelper,
}))
vi.mock('./qwen3-asr', () => ({
  isQwen3AsrPlatform: qwen3AsrPlatform,
  isQwen3AsrRuntimeInstalled: runtimeInstalled,
  getQwen3AsrModelDir: () => '/models/qwen3-asr',
  downloadQwen3AsrModel: download,
  isQwen3AsrInstalled: async () => true,
  getQwen3AsrStatus: async (_dir: string, locale: string) => ({
    engine: 'qwen3-asr',
    available: true,
    locale,
    localeSupported: true,
    assetsInstalled: false,
  }),
}))
vi.mock('./qwen3-asr-process', () => ({ transcribeQwen3AsrInWorker: transcribe }))

import { SystemSpeechError, UNSUPPORTED_SYSTEM_SPEECH } from '@chatbox/core/domain/settings'
import { SpeechHelperError } from './helper'
import { registerSpeechHandlers } from './ipc-handlers'

registerSpeechHandlers()

function sender() {
  let destroyed = false
  return {
    send: vi.fn(() => {
      if (destroyed) throw new Error('Object has been destroyed')
    }),
    isDestroyed: () => destroyed,
    destroy: () => {
      destroyed = true
    },
  }
}

function prepare(webContents: ReturnType<typeof sender>) {
  return handlers.get('speech:prepare')?.({ sender: webContents }, 'zh-CN')
}

beforeEach(() => {
  download.mockReset()
})

describe('speech:prepare on Qwen3-ASR', () => {
  it('shares one download, sends progress to every waiting window and skips destroyed ones', async () => {
    let reportProgress: (fraction: number) => void = () => {}
    let finish: () => void = () => {}
    download.mockImplementation((_fetch, _dir, onProgress: (fraction: number) => void) => {
      reportProgress = onProgress
      return new Promise<void>((resolve) => {
        finish = resolve
      })
    })
    const first = sender()
    const second = sender()
    const results = [prepare(first), prepare(second)]
    reportProgress(0.25)
    first.destroy()
    reportProgress(0.5)
    finish()

    expect(await Promise.all(results)).toEqual([{}, {}])
    expect(download).toHaveBeenCalledTimes(1)
    expect(first.send.mock.calls).toEqual([['speech:prepare-progress', 0.25]])
    expect(second.send.mock.calls).toEqual([
      ['speech:prepare-progress', 0.25],
      ['speech:prepare-progress', 0.5],
    ])
  })

  it('starts a new download after a failed one', async () => {
    download.mockRejectedValueOnce(new Error('network down')).mockResolvedValueOnce(undefined)
    expect(await prepare(sender())).toEqual({ error: 'network down' })
    expect(await prepare(sender())).toEqual({})
    expect(download).toHaveBeenCalledTimes(2)
  })
})

describe('speech:status on Qwen3-ASR', () => {
  it('explains a missing speech recognition runtime before the model download', async () => {
    runtimeInstalled.mockReturnValueOnce(false)
    expect(await handlers.get('speech:status')?.({}, 'zh-CN')).toEqual({
      ...UNSUPPORTED_SYSTEM_SPEECH,
      engine: 'qwen3-asr',
      unsupportedReason: 'helper-missing',
    })
  })
})

describe('speech:status during a Qwen3-ASR download', () => {
  it('reports the running download and its progress until it finishes', async () => {
    let reportProgress: (fraction: number) => void = () => {}
    let finish: () => void = () => {}
    download.mockImplementation((_fetch, _dir, onProgress: (fraction: number) => void) => {
      reportProgress = onProgress
      return new Promise<void>((resolve) => {
        finish = resolve
      })
    })
    const status = () => handlers.get('speech:status')?.({}, 'zh-CN') as Promise<{ downloadProgress?: number }>
    const result = prepare(sender())
    expect((await status()).downloadProgress).toBe(0)
    reportProgress(0.4)
    expect((await status()).downloadProgress).toBe(0.4)
    finish()
    await result
    expect((await status()).downloadProgress).toBeUndefined()
  })
})

describe('speech:transcribe on Qwen3-ASR', () => {
  it('returns the text recognized before a failure with the error', async () => {
    transcribe.mockRejectedValueOnce(new SystemSpeechError('decoder failed', 'failed', '前面识别的文字'))
    const request = { id: 'a', audio: new Uint8Array() }
    expect(await handlers.get('speech:transcribe')?.({}, request)).toEqual({
      error: 'decoder failed',
      code: 'failed',
      text: '前面识别的文字',
    })
  })
})

describe('speech:transcribe on the macOS helper', () => {
  it('returns the text the helper recognized before failing', async () => {
    qwen3AsrPlatform.mockReturnValueOnce(false)
    runSpeechHelper.mockRejectedValueOnce(new SpeechHelperError('Speech recognition was canceled', 'failed', '你好'))
    const request = { id: 'a', audio: new Uint8Array([1]), locale: 'zh-CN' }
    expect(await handlers.get('speech:transcribe')?.({}, request)).toEqual({
      error: 'Speech recognition was canceled',
      code: 'failed',
      text: '你好',
    })
  })
})
