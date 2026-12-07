import { ipcMain, type WebContents } from 'electron'
import {
  ON_DEVICE_EMBEDDING_MODEL_STRING,
  type OnDeviceEmbeddingDeleteResult,
  type OnDeviceEmbeddingStatus,
} from '../../shared/on-device-embedding'
import { getDatabase } from '../knowledge-base/db'
import { desktopSessionFetch } from '../main-fetch'
import { getLogger } from '../util'
import {
  downloadOnDeviceEmbeddingModel,
  getOnDeviceEmbeddingDirs,
  isOnDeviceEmbeddingInstalled,
  removeOnDeviceEmbeddingModel,
} from './model'
import { stopEmbeddingWorker } from './process'

const log = getLogger('on-device-embedding')

/**
 * Downloading and deleting write the same folders, so one of them runs at a time. Every window that starts the
 * download joins the running one and gets its progress.
 */
let operation: { kind: 'download'; done: Promise<void> } | { kind: 'delete' } | undefined
let downloadProgress = 0
const downloadSubscribers = new Set<WebContents>()

function sendProgress(fraction: number) {
  downloadProgress = fraction
  for (const sender of downloadSubscribers) {
    if (!sender.isDestroyed()) sender.send('on-device-embedding:download-progress', fraction)
  }
}

async function countKnowledgeBasesUsingModel() {
  const result = await getDatabase().execute('SELECT COUNT(*) AS count FROM knowledge_base WHERE embedding_model = ?', [
    ON_DEVICE_EMBEDDING_MODEL_STRING,
  ])
  return Number(result.rows[0]?.count ?? 0)
}

export function registerOnDeviceEmbeddingHandlers(knowledgeBaseReady: Promise<boolean>) {
  ipcMain.handle('on-device-embedding:status', async (): Promise<OnDeviceEmbeddingStatus> => {
    const status = {
      supported: await knowledgeBaseReady,
      installed: await isOnDeviceEmbeddingInstalled(getOnDeviceEmbeddingDirs()),
    }
    return operation?.kind === 'download' ? { ...status, downloadProgress } : status
  })

  ipcMain.handle('on-device-embedding:download', async (event): Promise<{ error?: string }> => {
    if (operation?.kind === 'delete') return { error: 'The model is being deleted' }
    downloadSubscribers.add(event.sender)
    try {
      if (!operation) {
        downloadProgress = 0
        const running = {
          kind: 'download' as const,
          done: downloadOnDeviceEmbeddingModel(desktopSessionFetch, getOnDeviceEmbeddingDirs(), sendProgress).finally(
            () => {
              if (operation === running) operation = undefined
            }
          ),
        }
        operation = running
      }
      await operation.done
      return {}
    } catch (error) {
      log.error('on-device embedding model download failed', error)
      return { error: error instanceof Error ? error.message : String(error) }
    } finally {
      downloadSubscribers.delete(event.sender)
    }
  })

  ipcMain.handle('on-device-embedding:delete', async (): Promise<OnDeviceEmbeddingDeleteResult> => {
    if (operation?.kind === 'download') return { error: 'The model is still downloading' }
    if (operation?.kind === 'delete') return { error: 'The model is being deleted' }
    // Taken before the first await, so a download cannot start between the checks and the removal.
    const deletion = { kind: 'delete' as const }
    operation = deletion
    try {
      const usedBy = await countKnowledgeBasesUsingModel()
      if (usedBy > 0) return { usedBy }
      stopEmbeddingWorker()
      await removeOnDeviceEmbeddingModel(getOnDeviceEmbeddingDirs())
      return {}
    } catch (error) {
      log.error('on-device embedding model deletion failed', error)
      return { error: error instanceof Error ? error.message : String(error) }
    } finally {
      if (operation === deletion) operation = undefined
    }
  })
}
