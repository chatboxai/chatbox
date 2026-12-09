import { Capacitor, type PluginListenerHandle, registerPlugin } from '@capacitor/core'
import {
  SystemSpeechError,
  type SystemSpeechErrorCode,
  type SystemSpeechLocales,
  systemSpeechStatusFromLocales,
} from '@chatbox/core/domain/settings'
import { v4 as uuidv4 } from 'uuid'
import type { LiveSpeechSession, LiveSystemSpeech } from './interfaces'

/** The app's `SystemSpeech` plugin (`ios/App/App/SystemSpeechPlugin.swift`, `android/.../SystemSpeechPlugin.java`). */
interface SystemSpeechPlugin {
  getSupportedLocales(): Promise<Omit<SystemSpeechLocales, 'engine'>>
  requestAccess(options?: { headset?: boolean }): Promise<{ granted: boolean }>
  start(options: { id: string; locale: string }): Promise<void>
  stop(options: { id: string }): Promise<void>
  cancel(options: { id: string }): Promise<void>
  /** Android only. */
  downloadModel(options: { locale: string }): Promise<{ status: 'installed' | 'scheduled' | 'opened-dialog' }>
  openSettings(): Promise<void>
  addListener(
    event: 'partial' | 'end',
    listener: (event: { id: string; text: string; isFinal?: boolean }) => void
  ): Promise<PluginListenerHandle>
  addListener(
    event: 'error',
    listener: (event: { id: string; code: SystemSpeechErrorCode; message: string; text?: string }) => void
  ): Promise<PluginListenerHandle>
  /** The input level from 0 to 1, about 12 times a second while listening. */
  addListener(event: 'level', listener: (event: { id: string; level: number }) => void): Promise<PluginListenerHandle>
  addListener(event: 'downloadProgress', listener: (event: { progress: number }) => void): Promise<PluginListenerHandle>
}

const plugin = registerPlugin<SystemSpeechPlugin>('SystemSpeech')

const ERROR_CODES: ReadonlySet<string> = new Set<SystemSpeechErrorCode>(['unsupported', 'permission-denied', 'timeout'])

function toSpeechError(error: unknown): SystemSpeechError {
  const { message, code } = error as { message?: string; code?: string }
  return new SystemSpeechError(
    message || String(error),
    code && ERROR_CODES.has(code) ? (code as SystemSpeechErrorCode) : 'failed'
  )
}

export async function requestRecordingAccess(): Promise<boolean> {
  return (await plugin.requestAccess({ headset: true })).granted
}

export function createMobileSystemSpeech(): LiveSystemSpeech {
  const platform = Capacitor.getPlatform()
  const android = platform === 'android'
  /** The recognizer's own tag for each Chatbox locale, from the last status check; downloads and listening use it. */
  const serviceLocales = new Map<string, string>()
  const serviceLocale = (locale: string) => serviceLocales.get(locale) ?? locale
  return {
    kind: 'live',
    keepsUnconfirmedTranscriptInDraft: platform === 'ios',

    async getStatus(locale) {
      const report = await plugin.getSupportedLocales()
      const status = systemSpeechStatusFromLocales(locale, {
        engine: android ? 'android-speech-recognizer' : 'sf-speech-recognizer',
        ...report,
      })
      if (status.serviceLocale) serviceLocales.set(locale, status.serviceLocale)
      else serviceLocales.delete(locale)
      return status
    },

    prepare: android
      ? async (locale, onProgress) => {
          const progress = await plugin.addListener('downloadProgress', (event) => onProgress(event.progress))
          try {
            await plugin.downloadModel({ locale: serviceLocale(locale) })
          } catch (error) {
            throw toSpeechError(error)
          } finally {
            void progress.remove()
          }
        }
      : undefined,

    async listen({ locale, onPartial, onLevel, signal }): Promise<LiveSpeechSession> {
      if (!(await plugin.requestAccess()).granted) {
        throw new SystemSpeechError('Microphone or speech recognition access is turned off', 'permission-denied')
      }
      const id = uuidv4()
      let settle: { resolve(text: string): void; reject(error: Error): void } | undefined
      const result = new Promise<string>((resolve, reject) => {
        settle = { resolve, reject }
      })
      const handles = await Promise.all([
        plugin.addListener('partial', (event) => event.id === id && onPartial(event.text)),
        plugin.addListener('level', (event) => event.id === id && onLevel(event.level)),
        plugin.addListener('end', (event) => {
          if (event.id !== id) return
          if (event.isFinal === false) {
            settle?.reject(
              new SystemSpeechError('Speech recognition did not return a final transcript.', 'timeout', event.text)
            )
          } else {
            settle?.resolve(event.text)
          }
        }),
        plugin.addListener(
          'error',
          (event) => event.id === id && settle?.reject(new SystemSpeechError(event.message, event.code, event.text))
        ),
      ])
      const removeListeners = () => {
        for (const handle of handles) void handle.remove()
      }
      void result.then(removeListeners, removeListeners)
      const session: LiveSpeechSession = {
        result,
        stop: () => void plugin.stop({ id }),
        cancel: () => {
          removeListeners()
          void plugin.cancel({ id })
        },
      }
      // Superseded while access or listeners were pending: never start the shared native recognizer.
      if (signal.aborted) {
        removeListeners()
        return session
      }
      try {
        await plugin.start({ id, locale: serviceLocale(locale) })
      } catch (error) {
        removeListeners()
        throw toSpeechError(error)
      }
      return session
    },

    openSettings: () => plugin.openSettings(),
  }
}
