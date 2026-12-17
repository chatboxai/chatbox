import { SystemSpeechError } from '@chatbox/core/domain/settings'
import type { ElectronIPC } from '@shared/electron-types'
import { describe, expect, it, vi } from 'vitest'
import { DesktopSystemSpeech } from './desktop_system_speech'

describe('DesktopSystemSpeech.transcribe', () => {
  it('keeps the text recognized before a cancel', async () => {
    let finish: (result: unknown) => void = () => undefined
    const invoke = vi.fn((channel: string) =>
      channel === 'speech:transcribe'
        ? new Promise((resolve) => {
            finish = resolve
          })
        : Promise.resolve()
    )
    const speech = new DesktopSystemSpeech({ invoke } as unknown as ElectronIPC)
    const controller = new AbortController()
    const pending = speech.transcribe(new Uint8Array([1]), { signal: controller.signal })
    controller.abort()
    expect(invoke).toHaveBeenCalledWith('speech:cancel', expect.any(String))
    finish({ error: 'Speech recognition was canceled', code: 'failed', text: '第一段。' })

    const error = await pending.catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SystemSpeechError)
    expect(error).toMatchObject({ text: '第一段。' })
  })
})
