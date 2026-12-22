// @vitest-environment jsdom
import type { SessionTranscriptPage, SessionTranscriptRequest } from '@chatbox/core/ports'
import { act, renderHook, waitFor } from '@testing-library/react'
import { type PropsWithChildren, StrictMode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { useSessionTranscriptWindow } from './use-session-transcript-window'

vi.mock('@chatbox/core/ports', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@chatbox/core/ports')>()),
  DEFAULT_TRANSCRIPT_PAGE_BYTES: 2 * 1024 * 1024,
}))

function page(request: SessionTranscriptRequest): SessionTranscriptPage {
  const messageId =
    typeof request.origin === 'object' && 'messageId' in request.origin ? request.origin.messageId : 'last'
  return {
    record: { id: request.sessionId, name: 'Conversation', activeThreadId: 'thread', storageFormat: 'rows' },
    revision: 1,
    payloadBytes: 100,
    messages: [
      {
        sessionId: request.sessionId,
        threadId: 'thread',
        messageId,
        parentMessageId: null,
        activeChildId: null,
        siblingOrder: 0,
        kind: 'message',
        status: 'settled',
        createdAt: 0,
        updatedAt: 0,
        branchId: null,
        message: { id: messageId, role: 'user', contentParts: [] },
      },
    ],
    threads: [
      {
        sessionId: request.sessionId,
        threadId: 'thread',
        threadOrder: -1,
        name: 'Current',
        createdAt: 0,
        rootMessageId: messageId,
        activeLeafMessageId: messageId,
      },
    ],
    anchor: { threadId: 'thread', messageId },
    older: null,
    newer: null,
  }
}

describe('useSessionTranscriptWindow', () => {
  it('opens the search target directly and only exposes readiness after the current layout acknowledgement', async () => {
    const source = { readTranscriptWindow: vi.fn(async (request: SessionTranscriptRequest) => page(request)) }
    const { result } = renderHook(() =>
      useSessionTranscriptWindow({ sessionId: 's', pageSize: 20, source, initialOrigin: { messageId: 'found' } })
    )
    await waitFor(() => expect(result.current.rows[0]?.messageId).toBe('found'))
    expect(source.readTranscriptWindow).toHaveBeenCalledTimes(1)
    expect(source.readTranscriptWindow).toHaveBeenLastCalledWith(
      expect.objectContaining({ origin: { messageId: 'found', align: 'center' }, limit: 20 })
    )
    expect(result.current.firstWindowReady).toBe(false)
    expect(result.current.layout?.kind).toBe('anchor')
    act(() => {
      result.current.controller.acknowledgeLayout(result.current.layout!.requestId)
    })
    expect(result.current.firstWindowReady).toBe(true)
  })

  it('creates a fresh pagination owner when the page-size configuration changes', async () => {
    const source = { readTranscriptWindow: vi.fn(async (request: SessionTranscriptRequest) => page(request)) }
    const { result, rerender } = renderHook(
      ({ pageSize }) => useSessionTranscriptWindow({ sessionId: 's', pageSize, source }),
      { initialProps: { pageSize: 20 } }
    )
    await waitFor(() => expect(result.current.pages).toHaveLength(1))
    const previous = result.current.controller
    act(() => {
      previous.acknowledgeLayout(result.current.layout!.requestId)
    })
    rerender({ pageSize: 50 })
    await waitFor(() => expect(result.current.pages).toHaveLength(1))
    expect(result.current.controller).not.toBe(previous)
    expect(previous.getSnapshot().pages).toEqual([])
    expect(result.current.pageSize).toBe(50)
    expect(result.current.firstWindowReady).toBe(false)
    expect(source.readTranscriptWindow).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 50 }))
  })

  it('survives strict effect setup and releases its pages after unmount', async () => {
    const source = { readTranscriptWindow: vi.fn(async (request: SessionTranscriptRequest) => page(request)) }
    const wrapper = ({ children }: PropsWithChildren) => <StrictMode>{children}</StrictMode>
    const { result, unmount } = renderHook(() => useSessionTranscriptWindow({ sessionId: 's', pageSize: 20, source }), {
      wrapper,
    })
    await waitFor(() => expect(result.current.pages).toHaveLength(1))
    const controller = result.current.controller
    expect(result.current.rows).toHaveLength(1)
    unmount()
    expect(controller.getSnapshot().pages).toEqual([])
    expect(controller.getSnapshot().firstWindowReady).toBe(false)
  })
})

it('prefetches links only after layout is acknowledged and aborts its background work on unmount', async () => {
  const source = {
    readTranscriptWindow: vi.fn(async (request: SessionTranscriptRequest) => page(request)),
    prefetchThreadLinks: vi.fn(
      async (_request: import('@chatbox/core/ports').SessionThreadRequest & { signal?: AbortSignal }) => {}
    ),
  }
  const { result, unmount } = renderHook(() => useSessionTranscriptWindow({ sessionId: 's', pageSize: 20, source }))
  await waitFor(() => expect(result.current.rows).toHaveLength(1))
  expect(source.prefetchThreadLinks).not.toHaveBeenCalled()
  act(() => {
    result.current.controller.acknowledgeLayout(result.current.layout!.requestId)
  })
  await waitFor(() => expect(source.prefetchThreadLinks).toHaveBeenCalledTimes(1))
  const request = source.prefetchThreadLinks.mock.calls[0][0]
  expect(request).toMatchObject({ sessionId: 's', threadId: 'thread', expectedRevision: 1 })
  expect(request.signal?.aborted).toBe(false)
  unmount()
  expect(request.signal?.aborted).toBe(true)
})

describe('session open preparation', () => {
  type PrepareRequest = import('@chatbox/core/ports').SessionOpenPreparationRequest

  function controllable() {
    const calls: Array<{ request: PrepareRequest; resolve(): void; reject(error: Error): void }> = []
    const prepareSession = vi.fn(
      (request: PrepareRequest) =>
        new Promise<void>((resolve, reject) => {
          calls.push({ request, resolve, reject })
          request.signal?.addEventListener('abort', () => reject(request.signal!.reason))
        })
    )
    return { calls, prepareSession }
  }

  it('shows preparation only while the session reports work, then reads the first window', async () => {
    const { calls, prepareSession } = controllable()
    const source = {
      prepareSession,
      readTranscriptWindow: vi.fn(async (request: SessionTranscriptRequest) => page(request)),
    }
    const { result } = renderHook(() => useSessionTranscriptWindow({ sessionId: 's', pageSize: 20, source }))
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].request.sessionId).toBe('s')
    expect(result.current.preparation).toBeNull()
    expect(source.readTranscriptWindow).not.toHaveBeenCalled()
    act(() => calls[0].request.onPreparing?.())
    expect(result.current.preparation).toEqual({ phase: 'running' })
    await act(async () => calls[0].resolve())
    await waitFor(() => expect(result.current.rows).toHaveLength(1))
    expect(result.current.preparation).toBeNull()
  })

  it('never publishes a preparation state for a session that is already prepared', async () => {
    const source = {
      prepareSession: vi.fn(async (_request: PrepareRequest) => {}),
      readTranscriptWindow: vi.fn(async (request: SessionTranscriptRequest) => page(request)),
    }
    const seen: unknown[] = []
    const { result } = renderHook(() => {
      const state = useSessionTranscriptWindow({ sessionId: 's', pageSize: 20, source })
      seen.push(state.preparation)
      return state
    })
    await waitFor(() => expect(result.current.rows).toHaveLength(1))
    expect(source.prepareSession).toHaveBeenCalledOnce()
    expect(seen.every((value) => value === null)).toBe(true)
  })

  it('aborts the preparation when the conversation is switched and opens the next one without waiting', async () => {
    const { calls, prepareSession } = controllable()
    const source = {
      prepareSession,
      readTranscriptWindow: vi.fn(async (request: SessionTranscriptRequest) => page(request)),
    }
    const { result, rerender } = renderHook(
      ({ sessionId }) => useSessionTranscriptWindow({ sessionId, pageSize: 20, source }),
      { initialProps: { sessionId: 'old' } }
    )
    await waitFor(() => expect(calls).toHaveLength(1))
    act(() => calls[0].request.onPreparing?.())
    expect(result.current.preparation).toEqual({ phase: 'running' })
    rerender({ sessionId: 'new' })
    expect(calls[0].request.signal?.aborted).toBe(true)
    await waitFor(() => expect(calls).toHaveLength(2))
    expect(result.current.preparation).toBeNull()
    await act(async () => calls[1].resolve())
    await waitFor(() => expect(result.current.rows[0]?.sessionId).toBe('new'))
    expect(source.readTranscriptWindow).toHaveBeenCalledTimes(1)
    expect(source.readTranscriptWindow.mock.calls[0][0].sessionId).toBe('new')
  })

  it('keeps a failed preparation visible, still opens the window, and retries on request', async () => {
    const { calls, prepareSession } = controllable()
    const source = {
      prepareSession,
      readTranscriptWindow: vi.fn(async (request: SessionTranscriptRequest) => page(request)),
    }
    const { result } = renderHook(() => useSessionTranscriptWindow({ sessionId: 's', pageSize: 20, source }))
    await waitFor(() => expect(calls).toHaveLength(1))
    act(() => calls[0].request.onPreparing?.())
    await act(async () => calls[0].reject(new Error('disk read failed')))
    await waitFor(() => expect(result.current.rows).toHaveLength(1))
    expect(result.current.preparation).toMatchObject({ phase: 'failed', error: { message: 'disk read failed' } })
    let retried: Promise<boolean> | undefined
    act(() => {
      retried = result.current.controller.retryPreparation()
    })
    expect(result.current.preparation).toEqual({ phase: 'running' })
    await waitFor(() => expect(calls).toHaveLength(2))
    await act(async () => calls[1].resolve())
    await expect(retried).resolves.toBe(true)
    expect(result.current.preparation).toBeNull()
    expect(source.readTranscriptWindow).toHaveBeenCalledOnce()
  })

  it('ends a running preparation on unmount', async () => {
    const { calls, prepareSession } = controllable()
    const source = {
      prepareSession,
      readTranscriptWindow: vi.fn(async (request: SessionTranscriptRequest) => page(request)),
    }
    const { result, unmount } = renderHook(() => useSessionTranscriptWindow({ sessionId: 's', pageSize: 20, source }))
    await waitFor(() => expect(calls).toHaveLength(1))
    act(() => calls[0].request.onPreparing?.())
    const controller = result.current.controller
    unmount()
    expect(calls[0].request.signal?.aborted).toBe(true)
    expect(controller.getSnapshot().preparation).toBeNull()
  })
})
