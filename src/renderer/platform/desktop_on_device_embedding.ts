import type { ElectronIPC } from '@shared/electron-types'
import type { OnDeviceEmbeddingDeleteResult, OnDeviceEmbeddingStatus } from '@shared/on-device-embedding'
import type { OnDeviceEmbedding } from './interfaces'

export class DesktopOnDeviceEmbedding implements OnDeviceEmbedding {
  constructor(private readonly ipc: ElectronIPC) {}

  getStatus(): Promise<OnDeviceEmbeddingStatus> {
    return this.ipc.invoke('on-device-embedding:status')
  }

  async download(onProgress: (fraction: number) => void): Promise<void> {
    const unsubscribe = this.ipc.onOnDeviceEmbeddingDownloadProgress(onProgress)
    try {
      const result: { error?: string } = await this.ipc.invoke('on-device-embedding:download')
      if (result.error) throw new Error(result.error)
    } finally {
      unsubscribe()
    }
  }

  delete(): Promise<OnDeviceEmbeddingDeleteResult> {
    return this.ipc.invoke('on-device-embedding:delete')
  }
}
