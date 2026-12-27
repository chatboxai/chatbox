import type { SessionOpenPreparationRequest } from '@chatbox/core/ports'

const MAX_PREVIEW_DELAY_MS = 60_000

/** Clamp a development preview delay; anything invalid disables it. */
export function parsePreparationPreviewDelay(value: string | null | undefined): number {
  if (!value) return 0
  const delay = Number(value)
  if (!Number.isFinite(delay) || delay <= 0) return 0
  return Math.min(Math.round(delay), MAX_PREVIEW_DELAY_MS)
}

/**
 * Development preview only: keeps an open preparation that had real work in its running state
 * for `delayMs` more, so its status can be inspected. Prepared sessions are not delayed.
 */
export function delayReportedPreparation(
  prepare: (request: SessionOpenPreparationRequest) => Promise<void>,
  delayMs: number
): (request: SessionOpenPreparationRequest) => Promise<void> {
  return async (request) => {
    let reported = false
    await prepare({
      ...request,
      onPreparing: () => {
        reported = true
        request.onPreparing?.()
      },
    })
    if (!reported || delayMs <= 0) return
    await new Promise<void>((resolve, reject) => {
      const signal = request.signal
      const onAbort = () => {
        clearTimeout(timer)
        const error = new Error('Operation canceled')
        error.name = 'AbortError'
        reject(error)
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }, delayMs)
      if (signal?.aborted) onAbort()
      else signal?.addEventListener('abort', onAbort, { once: true })
    })
  }
}
