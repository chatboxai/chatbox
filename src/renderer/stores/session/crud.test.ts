import type { Message, SessionHeader } from '@shared/types'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { generationRuntimeMock, sessionsMock, sessionQueryBridgeMock, clearQueueMock } = vi.hoisted(() => ({
  generationRuntimeMock: {
    clearSessionStop: vi.fn(),
    beginSessionStop: vi.fn(),
    getActiveMessageIds: vi.fn((_sessionId: string) => new Set<string>()),
    requestAbort: vi.fn(),
  },
  sessionsMock: {
    createSession: vi.fn(async (session: Omit<SessionHeader, 'id'> & { messages: readonly Message[] }) => ({
      ...session,
      id: 'created-1',
    })),
    deleteSession: vi.fn().mockResolvedValue(undefined),
    deleteSessions: vi.fn().mockResolvedValue(undefined),
    listArchivedSessionsMeta: vi.fn().mockResolvedValue([]),
    listSessionFolders: vi.fn().mockResolvedValue([]),
    moveSessionToFolder: vi.fn().mockResolvedValue(undefined),
  },
  sessionQueryBridgeMock: {
    getCachedHeader: vi.fn(),
    listSessionsMeta: vi.fn().mockResolvedValue([]),
    updateSessionListData: vi.fn(),
  },
  clearQueueMock: vi.fn(),
}))

vi.mock('@/app/renderer-application', () => {
  return {
    getMetaStorage: vi.fn(),
    rendererApplication: {
      generationRuntime: generationRuntimeMock,
      sessions: sessionsMock,
      sessionQueryBridge: sessionQueryBridgeMock,
    },
  }
})
vi.mock('@/platform', () => ({ default: { isDesktopLike: false } }))
vi.mock('@/navigation', () => ({
  getRouter: () => ({ navigate: vi.fn() }),
  getRouteSessionId: () => null,
  navigateToDynamicPath: vi.fn(),
}))
vi.mock('@/storage/SessionMetaStorage', () => ({ sortSessionRecords: vi.fn((records: unknown) => records) }))
vi.mock('../atoms', async () => ({ currentSessionIdAtom: (await import('jotai')).atom<string | null>(null) }))
vi.mock('../scrollActions', () => ({ clearAutoScroll: vi.fn() }))
vi.mock('../sessionActivityStore', () => ({ clearSessionActivity: vi.fn() }))
vi.mock('../sessionHelpers', () => ({ initEmptyChatSession: vi.fn() }))
vi.mock('./message-queue', () => ({ clearQueue: clearQueueMock }))
vi.mock('../uiStore', () => ({ uiStore: { getState: () => ({ collapsedSessionFolderIds: [] }) } }))

import type { SessionMetaRecord } from '@shared/types'
import { getMetaStorage } from '@/app/renderer-application'
import { navigateToDynamicPath } from '@/navigation'
import { initEmptyChatSession } from '../sessionHelpers'
import { createEmptyWithModel, deleteAllArchivedSessions, deleteSession, deleteSessions, reorderSessions } from './crud'

beforeEach(() => {
  vi.clearAllMocks()
  generationRuntimeMock.getActiveMessageIds.mockReturnValue(new Set<string>())
})

describe('deleteSession', () => {
  it('fences the session and aborts registered generation preparations before the repository delete', async () => {
    generationRuntimeMock.getActiveMessageIds.mockReturnValue(new Set(['streaming-1', 'placeholder-2']))

    await deleteSession('session-1')

    // Preparing generations must be stopped before the conversation is deleted.
    expect(generationRuntimeMock.beginSessionStop).toHaveBeenCalledWith('session-1', 'session-deleted')
    expect(generationRuntimeMock.requestAbort).toHaveBeenCalledWith('session-1', 'streaming-1', 'session-deleted')
    expect(generationRuntimeMock.requestAbort).toHaveBeenCalledWith('session-1', 'placeholder-2', 'session-deleted')
    expect(generationRuntimeMock.requestAbort).toHaveBeenCalledTimes(2)
    const lastAbortOrder = Math.max(...generationRuntimeMock.requestAbort.mock.invocationCallOrder)
    expect(lastAbortOrder).toBeLessThan(sessionsMock.deleteSession.mock.invocationCallOrder[0])
    expect(clearQueueMock).toHaveBeenCalledWith('session-1')
    expect(generationRuntimeMock.clearSessionStop).toHaveBeenCalledWith('session-1')
  })

  it('still deletes when the session surface is not cached', async () => {
    generationRuntimeMock.getActiveMessageIds.mockReturnValue(new Set(['streaming-1']))

    await deleteSession('session-1')

    expect(generationRuntimeMock.requestAbort).toHaveBeenCalledWith('session-1', 'streaming-1', 'session-deleted')
    expect(generationRuntimeMock.requestAbort).toHaveBeenCalledTimes(1)
    expect(sessionsMock.deleteSession).toHaveBeenCalledWith('session-1')
  })

  it('never fetches the session surface to scan for placeholders', async () => {
    await deleteSession('session-1')

    expect(sessionQueryBridgeMock.getCachedHeader).not.toHaveBeenCalled()
  })
})

describe('deleteSessions', () => {
  it('aborts in-flight generations of every session before the bulk delete', async () => {
    generationRuntimeMock.getActiveMessageIds.mockImplementation((sessionId: string) =>
      sessionId === 'session-2' ? new Set(['streaming-2']) : new Set<string>()
    )

    await deleteSessions(['session-1', 'session-2'])

    expect(generationRuntimeMock.requestAbort).toHaveBeenCalledWith('session-2', 'streaming-2', 'session-deleted')
    expect(sessionQueryBridgeMock.getCachedHeader).not.toHaveBeenCalled()
    expect(sessionsMock.deleteSessions).toHaveBeenCalledWith(['session-1', 'session-2'])
    expect(clearQueueMock).toHaveBeenCalledWith('session-1')
    expect(clearQueueMock).toHaveBeenCalledWith('session-2')
    expect(generationRuntimeMock.clearSessionStop).toHaveBeenCalledWith('session-1')
    expect(generationRuntimeMock.clearSessionStop).toHaveBeenCalledWith('session-2')
  })
})

describe('deleteAllArchivedSessions', () => {
  it('deletes every archived session through the bulk delete path', async () => {
    sessionsMock.listArchivedSessionsMeta.mockResolvedValue([{ id: 'archived-1' }, { id: 'archived-2' }])

    await deleteAllArchivedSessions()

    expect(sessionsMock.deleteSessions).toHaveBeenCalledWith(['archived-1', 'archived-2'])
    expect(clearQueueMock).toHaveBeenCalledWith('archived-1')
    expect(clearQueueMock).toHaveBeenCalledWith('archived-2')
  })

  it('does nothing when there are no archived sessions', async () => {
    sessionsMock.listArchivedSessionsMeta.mockResolvedValue([])

    await deleteAllArchivedSessions()

    expect(sessionsMock.deleteSessions).not.toHaveBeenCalled()
  })
})

describe('reorderSessions', () => {
  const record = (id: string, sortOrder: number, folderId: string): SessionMetaRecord => ({
    id,
    name: id,
    sortOrder,
    createdAt: sortOrder,
    folderId,
  })

  it('places a chat dropped at the end of the loaded rows before the next stored chat of that folder', async () => {
    const loaded = [record('a1', 100, 'A'), record('a2', 90, 'A'), record('b1', 80, 'B')]
    const stored = [...loaded, record('b2', 70, 'B'), record('b3', 60, 'B')]
    sessionQueryBridgeMock.listSessionsMeta.mockResolvedValue(loaded)
    sessionsMock.listSessionFolders.mockResolvedValue([
      { id: 'A', name: 'A' },
      { id: 'B', name: 'B' },
    ])
    vi.mocked(getMetaStorage).mockResolvedValue({
      getAll: () => Promise.resolve(stored),
    } as unknown as Awaited<ReturnType<typeof getMetaStorage>>)

    await reorderSessions('a2', 'b1')

    expect(sessionsMock.moveSessionToFolder).toHaveBeenCalledWith('a2', 'B', 75)
  })
})

describe('createEmptyWithModel', () => {
  it('creates an empty chat with the chosen model and switches to it', async () => {
    vi.mocked(initEmptyChatSession).mockReturnValue({
      name: 'Untitled',
      type: 'chat',
      threadName: '',
      messages: [],
      settings: { provider: 'openai', modelId: 'gpt-5' },
    })

    const session = await createEmptyWithModel('ollama', 'qwen3:8b')

    expect(sessionsMock.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'chat', messages: [], settings: { provider: 'ollama', modelId: 'qwen3:8b' } })
    )
    expect(session.id).toBe('created-1')
    expect(navigateToDynamicPath).toHaveBeenCalledWith({ to: '/session/created-1' })
  })
})
