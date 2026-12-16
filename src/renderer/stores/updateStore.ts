import { t } from 'i18next'
import { create } from 'zustand'
import { getLogger } from '@/lib/utils'
import platform from '@/platform'

const log = getLogger('update-store')

export type UpdateStatus = 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'downloaded' | 'error'

interface UpdateState {
  status: UpdateStatus
  progress: number
  /** Bytes downloaded and the package size, as reported by the updater while downloading. */
  downloadedBytes: number | null
  totalBytes: number | null
  version: string | null
  error: string | null
  lastCheckedAt: number | null
  dismissedVersion: string | null
}

interface UpdateActions {
  dismiss(): void
}

export const useUpdateStore = create<UpdateState & UpdateActions>((set, get) => ({
  status: 'idle',
  progress: 0,
  downloadedBytes: null,
  totalBytes: null,
  version: null,
  error: null,
  lastCheckedAt: null,
  dismissedVersion: null,

  dismiss() {
    set({ dismissedVersion: get().version })
  },
}))

export function installUpdate() {
  platform.installUpdate().catch(() => {
    useUpdateStore.setState({ status: 'error', error: t('Update failed') })
  })
}

let initialized = false

/**
 * Initialize update event listeners (desktop only).
 * Idempotent — safe to call multiple times (e.g., during hot reload).
 */
export function initUpdateListeners() {
  if (initialized) return
  initialized = true

  if (platform.onUpdaterChecking) {
    platform.onUpdaterChecking(() => {
      useUpdateStore.setState({ status: 'checking', error: null })
    })
  }

  if (platform.onUpdaterAvailable) {
    platform.onUpdaterAvailable((data) => {
      const { dismissedVersion } = useUpdateStore.getState()
      useUpdateStore.setState({
        status: 'available',
        version: data.version,
        dismissedVersion: dismissedVersion === data.version ? dismissedVersion : null,
      })
    })
  }

  if (platform.onUpdaterNotAvailable) {
    platform.onUpdaterNotAvailable(() => {
      const { status } = useUpdateStore.getState()
      if (status === 'checking') {
        useUpdateStore.setState({ status: 'up-to-date', lastCheckedAt: Date.now() })
      }
    })
  }

  if (platform.onUpdaterProgress) {
    platform.onUpdaterProgress((data) => {
      const { progress, status } = useUpdateStore.getState()
      if (status === 'downloading' && progress === data.percent) return
      useUpdateStore.setState({
        status: 'downloading',
        progress: data.percent,
        downloadedBytes: data.transferred,
        totalBytes: data.total,
      })
    })
  }

  if (platform.onUpdaterDownloaded) {
    platform.onUpdaterDownloaded((data) => {
      const { dismissedVersion } = useUpdateStore.getState()
      useUpdateStore.setState({
        status: 'downloaded',
        version: data.version,
        progress: 100,
        dismissedVersion: dismissedVersion === data.version ? dismissedVersion : null,
      })
    })
  }

  if (platform.onUpdaterError) {
    platform.onUpdaterError((data) => {
      // The raw updater message is for diagnostics; the update card shows a translated explanation.
      log.error('Updater error:', data.message)
      useUpdateStore.setState({ status: 'error', error: data.message, progress: 0 })
    })
  }
}
