import type { SessionOpenPreparationRequest } from '@chatbox/core/ports'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { delayReportedPreparation } from './session-preparation-delay'

describe('delayReportedPreparation', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('holds a preparation that reported work for the preview delay', async () => {
    const onPreparing = vi.fn()
    const prepare = delayReportedPreparation(async (request: SessionOpenPreparationRequest) => {
      request.onPreparing?.()
    }, 3000)
    let done = false
    void prepare({ sessionId: 's', onPreparing }).then(() => {
      done = true
    })
    await vi.advanceTimersByTimeAsync(2999)
    expect(onPreparing).toHaveBeenCalledOnce()
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(done).toBe(true)
  })

  it('does not delay a session that is already prepared', async () => {
    const prepare = delayReportedPreparation(async () => {}, 3000)
    await expect(prepare({ sessionId: 's' })).resolves.toBeUndefined()
  })

  it('ends the delay when the open is abandoned', async () => {
    const abort = new AbortController()
    const prepare = delayReportedPreparation(async (request: SessionOpenPreparationRequest) => {
      request.onPreparing?.()
    }, 3000)
    const pending = prepare({ sessionId: 's', signal: abort.signal })
    await vi.advanceTimersByTimeAsync(10)
    abort.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })
})
