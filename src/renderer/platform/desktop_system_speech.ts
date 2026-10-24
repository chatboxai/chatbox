import { SystemSpeechError, type SystemSpeechResult, type SystemSpeechStatus } from '@chatbox/core/domain/settings'
import type { ElectronIPC } from '@shared/electron-types'
import { v4 as uuidv4 } from 'uuid'
import type { FileSystemSpeech } from './interfaces'

/** macOS recognition through the bundled `chatbox-speech` helper; other desktop systems report unsupported. */
export class DesktopSystemSpeech implements FileSystemSpeech {
  readonly kind = 'file'

  constructor(private readonly ipc: ElectronIPC) {}

  getStatus(locale: string): Promise<SystemSpeechStatus> {
    return this.ipc.invoke('speech:status', locale)
  }

  async prepare(locale: string, onProgress: (fraction: number) => void): Promise<void> {
    const unsubscribe = this.ipc.onSpeechPrepareProgress(onProgress)
    try {
      const result: { error?: string } = await this.ipc.invoke('speech:prepare', locale)
      if (result.error) throw new SystemSpeechError(result.error, 'failed')
    } finally {
      unsubscribe()
    }
  }

  async transcribe(wav: Uint8Array, options: { locale?: string; signal?: AbortSignal }): Promise<string> {
    const id = uuidv4()
    const cancel = () => void this.ipc.invoke('speech:cancel', id)
    options.signal?.addEventListener('abort', cancel, { once: true })
    try {
      const result: SystemSpeechResult = await this.ipc.invoke('speech:transcribe', {
        id,
        audio: wav,
        locale: options.locale,
      })
      if ('error' in result) throw new SystemSpeechError(result.error, result.code, result.text)
      return result.text
    } finally {
      options.signal?.removeEventListener('abort', cancel)
    }
  }
}
