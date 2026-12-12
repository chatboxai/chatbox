import type { SessionOpenPreparationRequest } from '@chatbox/core/ports'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  delayMs: 0,
  sessions: {
    readSessionTranscriptWindow: vi.fn(),
    prefetchSessionThreadLinks: vi.fn(),
    prepareSessionForOpen: vi.fn(async (request: SessionOpenPreparationRequest) => {
      request.onPreparing?.()
    }),
  },
}))
vi.mock('@/app/renderer-application', () => ({ rendererApplication: { sessions: h.sessions } }))
vi.mock('@/platform', () => ({ default: { type: 'web' } }))
vi.mock('@/utils/dev-launch', () => ({ getRendererSlowLibraryBackfillMs: () => h.delayMs }))

describe('classic transcript source', () => {
  beforeEach(() => {
    vi.resetModules()
    h.sessions.prepareSessionForOpen.mockClear()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('prepares sessions through the shared session service', async () => {
    h.delayMs = 0
    const { getSessionTranscriptSource } = await import('./useSessionPresentation')
    const source = getSessionTranscriptSource()
    expect(source).toBe(h.sessions)
    expect(source.prepareSessionForOpen).toBe(h.sessions.prepareSessionForOpen)
  })

  it('holds a preparation with real work for the development preview delay', async () => {
    h.delayMs = 3000
    vi.useFakeTimers()
    const { getSessionTranscriptSource } = await import('./useSessionPresentation')
    const onPreparing = vi.fn()
    let done = false
    void getSessionTranscriptSource().prepareSessionForOpen!({ sessionId: 's', onPreparing }).then(() => {
      done = true
    })
    await vi.advanceTimersByTimeAsync(2999)
    expect(h.sessions.prepareSessionForOpen).toHaveBeenCalledOnce()
    expect(onPreparing).toHaveBeenCalledOnce()
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(done).toBe(true)
  })
})
