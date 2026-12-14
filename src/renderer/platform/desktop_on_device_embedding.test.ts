import type { ElectronIPC } from '@shared/electron-types'
import { describe, expect, it, vi } from 'vitest'
import { DesktopOnDeviceEmbedding } from './desktop_on_device_embedding'

function fakeIpc(result: unknown) {
  let listener: (fraction: number) => void = () => undefined
  const unsubscribe = vi.fn()
  const ipc = {
    invoke: vi.fn(async () => {
      listener(0.5)
      return result
    }),
    onOnDeviceEmbeddingDownloadProgress: vi.fn((callback: (fraction: number) => void) => {
      listener = callback
      return unsubscribe
    }),
  }
  return { ipc: ipc as unknown as ElectronIPC, invoke: ipc.invoke, unsubscribe }
}

describe('DesktopOnDeviceEmbedding.download', () => {
  it('reports progress until the download finishes', async () => {
    const { ipc, invoke, unsubscribe } = fakeIpc({})
    const progress: number[] = []
    await new DesktopOnDeviceEmbedding(ipc).download((fraction) => progress.push(fraction))
    expect(invoke).toHaveBeenCalledWith('on-device-embedding:download')
    expect(progress).toEqual([0.5])
    expect(unsubscribe).toHaveBeenCalled()
  })

  it('rejects with the reason the download failed', async () => {
    const { ipc, unsubscribe } = fakeIpc({ error: 'checksum mismatch' })
    await expect(new DesktopOnDeviceEmbedding(ipc).download(() => {})).rejects.toThrow('checksum mismatch')
    expect(unsubscribe).toHaveBeenCalled()
  })
})
