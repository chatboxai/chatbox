import { describe, expect, it, vi } from 'vitest'
import platform from '@/platform'
import { initUpdateListeners, useUpdateStore } from './updateStore'

vi.mock('@/platform', () => ({ default: { onUpdaterNotAvailable: vi.fn(), onUpdaterProgress: vi.fn() } }))

// Listeners register once per module, so every callback is captured before the first initialization.
let reportProgress: Parameters<NonNullable<typeof platform.onUpdaterProgress>>[0] | undefined
vi.mocked(platform.onUpdaterProgress!).mockImplementation((callback) => {
  reportProgress = callback
  return () => {}
})

describe('update check result', () => {
  it('keeps the successful check visible and preserves newer download state', () => {
    vi.useFakeTimers()
    try {
      let notify: (() => void) | undefined
      vi.mocked(platform.onUpdaterNotAvailable!).mockImplementation((callback) => {
        notify = callback
        return () => {}
      })
      initUpdateListeners()
      useUpdateStore.setState({ status: 'checking' })
      notify?.()
      expect(useUpdateStore.getState().status).toBe('up-to-date')
      expect(useUpdateStore.getState().lastCheckedAt).toBe(Date.now())
      vi.advanceTimersByTime(30_000)
      expect(useUpdateStore.getState().status).toBe('up-to-date')
      useUpdateStore.setState({ status: 'downloading', progress: 42 })
      notify?.()
      expect(useUpdateStore.getState().status).toBe('downloading')
      expect(useUpdateStore.getState().progress).toBe(42)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('download progress', () => {
  it('keeps the downloaded and total bytes for the update card', () => {
    initUpdateListeners()
    useUpdateStore.setState({ status: 'downloading', progress: 0 })
    reportProgress?.({ percent: 45, bytesPerSecond: 1_000_000, transferred: 38 * 1024 * 1024, total: 84 * 1024 * 1024 })
    expect(useUpdateStore.getState()).toMatchObject({
      status: 'downloading',
      progress: 45,
      downloadedBytes: 38 * 1024 * 1024,
      totalBytes: 84 * 1024 * 1024,
    })
  })
})
