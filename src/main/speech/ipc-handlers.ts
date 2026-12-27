import { randomUUID } from 'node:crypto'
import { rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  SystemSpeechError,
  type SystemSpeechResult,
  type SystemSpeechStatus,
  UNSUPPORTED_SYSTEM_SPEECH,
} from '@chatbox/core/domain/settings'
import { ipcMain, systemPreferences, type WebContents } from 'electron'
import { desktopSessionFetch } from '../main-fetch'
import { getLogger } from '../util'
import { getSpeechHelperPath, runSpeechHelper, SpeechHelperError } from './helper'
import {
  downloadQwen3AsrModel,
  getQwen3AsrModelDir,
  getQwen3AsrStatus,
  isQwen3AsrInstalled,
  isQwen3AsrPlatform,
  isQwen3AsrRuntimeInstalled,
} from './qwen3-asr'
import { transcribeQwen3AsrInWorker } from './qwen3-asr-process'

const log = getLogger('speech')

const runningTranscriptions = new Map<string, AbortController>()
// The settings page and the input box can both start the model download; they share one, and every window
// waiting on it gets its progress.
let qwen3AsrDownload: Promise<void> | undefined
let qwen3AsrDownloadProgress = 0
const qwen3AsrDownloadSubscribers = new Set<WebContents>()

function sendQwen3AsrProgress(fraction: number) {
  qwen3AsrDownloadProgress = fraction
  for (const sender of qwen3AsrDownloadSubscribers) {
    if (!sender.isDestroyed()) sender.send('speech:prepare-progress', fraction)
  }
}

function localeArgs(locale?: string) {
  return locale ? ['--locale', locale] : []
}

function toFailure(error: unknown): Extract<SystemSpeechResult, { error: string }> {
  if (error instanceof SpeechHelperError) return { error: error.message, code: error.code, text: error.text }
  if (error instanceof SystemSpeechError) return { error: error.message, code: error.code, text: error.text }
  return { error: error instanceof Error ? error.message : String(error), code: 'failed' }
}

export function registerSpeechHandlers() {
  ipcMain.handle('speech:request-microphone', () => {
    if (process.platform !== 'darwin') return true
    return systemPreferences.askForMediaAccess('microphone')
  })

  ipcMain.handle('speech:status', async (_event, locale: string): Promise<SystemSpeechStatus> => {
    if (isQwen3AsrPlatform()) {
      if (!isQwen3AsrRuntimeInstalled()) {
        return { ...UNSUPPORTED_SYSTEM_SPEECH, engine: 'qwen3-asr', unsupportedReason: 'helper-missing' }
      }
      const status = await getQwen3AsrStatus(getQwen3AsrModelDir(), locale)
      return qwen3AsrDownload ? { ...status, downloadProgress: qwen3AsrDownloadProgress } : status
    }
    if (process.platform !== 'darwin') return UNSUPPORTED_SYSTEM_SPEECH
    const helperPath = getSpeechHelperPath()
    if (!helperPath) return { ...UNSUPPORTED_SYSTEM_SPEECH, unsupportedReason: 'helper-missing' }
    try {
      return (await runSpeechHelper(helperPath, ['status', ...localeArgs(locale)], {
        timeoutMs: 15_000,
      })) as unknown as SystemSpeechStatus
    } catch (error) {
      log.error('speech status failed', error)
      return { ...UNSUPPORTED_SYSTEM_SPEECH, unsupportedReason: 'check-failed' }
    }
  })

  ipcMain.handle('speech:prepare', async (event, locale?: string): Promise<{ error?: string }> => {
    if (isQwen3AsrPlatform()) {
      qwen3AsrDownloadSubscribers.add(event.sender)
      try {
        if (!qwen3AsrDownload) qwen3AsrDownloadProgress = 0
        qwen3AsrDownload ??= downloadQwen3AsrModel(
          desktopSessionFetch,
          getQwen3AsrModelDir(),
          sendQwen3AsrProgress
        ).finally(() => {
          qwen3AsrDownload = undefined
        })
        await qwen3AsrDownload
        return {}
      } catch (error) {
        log.error('speech model download failed', error)
        return { error: toFailure(error).error }
      } finally {
        qwen3AsrDownloadSubscribers.delete(event.sender)
      }
    }
    const helperPath = getSpeechHelperPath()
    if (!helperPath) return { error: 'On-device speech recognition is not available on this device' }
    try {
      await runSpeechHelper(helperPath, ['prepare', ...localeArgs(locale)], {
        timeoutMs: 30 * 60_000,
        onLine: (line) => {
          if (typeof line.progress === 'number') event.sender.send('speech:prepare-progress', line.progress)
        },
      })
      return {}
    } catch (error) {
      return { error: toFailure(error).error }
    }
  })

  ipcMain.handle(
    'speech:transcribe',
    async (_event, request: { id: string; audio: Uint8Array; locale?: string }): Promise<SystemSpeechResult> => {
      if (isQwen3AsrPlatform()) return transcribeQwen3Asr(request)
      const helperPath = getSpeechHelperPath()
      if (!helperPath)
        return { error: 'On-device speech recognition is not available on this device', code: 'unsupported' }
      const controller = new AbortController()
      runningTranscriptions.set(request.id, controller)
      const file = path.join(os.tmpdir(), `chatbox-speech-${randomUUID()}.wav`)
      try {
        await writeFile(file, request.audio)
        const result = await runSpeechHelper(
          helperPath,
          ['transcribe', '--file', file, ...localeArgs(request.locale)],
          {
            timeoutMs: 120_000,
            signal: controller.signal,
          }
        )
        return { text: typeof result.text === 'string' ? result.text : '' }
      } catch (error) {
        return toFailure(error)
      } finally {
        runningTranscriptions.delete(request.id)
        await rm(file, { force: true })
      }
    }
  )

  ipcMain.handle('speech:cancel', (_event, id: string) => {
    runningTranscriptions.get(id)?.abort()
  })
}

async function transcribeQwen3Asr(request: { id: string; audio: Uint8Array }): Promise<SystemSpeechResult> {
  const modelDir = getQwen3AsrModelDir()
  if (!(await isQwen3AsrInstalled(modelDir))) {
    return { error: 'The speech recognition model is not downloaded', code: 'unsupported' }
  }
  const controller = new AbortController()
  runningTranscriptions.set(request.id, controller)
  try {
    return { text: await transcribeQwen3AsrInWorker(modelDir, request.audio, controller.signal) }
  } catch (error) {
    log.error('qwen3-asr transcription failed', error)
    return toFailure(error)
  } finally {
    runningTranscriptions.delete(request.id)
  }
}
