import type { Message, Session } from '@shared/types'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  // The message queue persists itself to localStorage, which node's test env lacks.
  const backing = new Map<string, string>()
  globalThis.localStorage = {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => void backing.set(key, value),
    removeItem: (key: string) => void backing.delete(key),
    clear: () => backing.clear(),
    key: () => null,
    get length() {
      return backing.size
    },
  } as Storage
  return {
    getSession: vi.fn(),
    insertMessage: vi.fn(),
    insertMessages: vi.fn(),
    generate: vi.fn(),
    compaction: vi.fn(),
    notifySessionLockBlocked: vi.fn(),
    platform: { type: 'mobile', isDesktopLike: false },
    settings: { provider: 'chatbox-ai', modelId: 'deepseek-v4-flash' },
  }
})
vi.mock('@/app/renderer-application', async () => {
  const { GenerationRuntimeStore } = await import('@chatbox/core/generation')
  const { createRowSessionFixtureReads } = await import('./testing/row-session-fixture')
  return {
    rendererApplication: {
      generationRuntime: new GenerationRuntimeStore(),
      sessions: {
        ...createRowSessionFixtureReads(mocks.getSession),
        insertMessage: mocks.insertMessage,
        insertMessages: mocks.insertMessages,
      },
      sessionQueryBridge: { getSession: mocks.getSession },
    },
  }
})
vi.mock('@/platform', () => ({ default: mocks.platform }))
vi.mock('@/utils/session-lock-copy', () => ({ notifySessionLockBlocked: mocks.notifySessionLockBlocked }))
vi.mock('@/lib/utils', () => ({ getLogger: () => ({ error: vi.fn(), warn: vi.fn() }) }))
vi.mock('@/adapters', () => ({ createModel: vi.fn().mockResolvedValue({}) }))
vi.mock('@/packages/context-management', () => ({ runCompactionWithUIState: mocks.compaction }))
vi.mock('@/packages/model-setting-utils', () => ({ getMessageProviderName: vi.fn(), getModelDisplayName: vi.fn() }))
vi.mock('@/packages/token', () => ({ estimateTokensFromMessages: vi.fn().mockReturnValue(1) }))
vi.mock('@/utils/sentry', () => ({ reportError: vi.fn() }))
vi.mock('./session-settings', () => ({
  getSessionHeader: mocks.getSession,
  getSessionSettings: vi.fn().mockResolvedValue(mocks.settings),
  getSessionTokenModel: vi.fn().mockReturnValue('deepseek'),
}))
vi.mock('./agent-mode', () => ({ getSessionAgentModeEntry: () => ({ value: 'off' }) }))
vi.mock('./generation', () => ({ _generateWithoutSessionLock: mocks.generate }))
vi.mock('../sessionActivityStore', () => ({ markSessionReplyFailed: vi.fn() }))
vi.mock('../sessionAttachmentRagIndexing', () => ({ ensureMessageFileSessionAttachment: vi.fn() }))
vi.mock('../settingActions', () => ({ isPro: () => false, getRemoteConfig: vi.fn().mockResolvedValue({}) }))
vi.mock('../settingsStore', () => ({ settingsStore: { getState: () => ({ getSettings: () => mocks.settings }) } }))
vi.mock('./utils', () => ({ getSessionWebBrowsing: () => false }))
vi.mock('./action-guard', () => ({ guardSessionAction: vi.fn().mockResolvedValue(true) }))

import { resetSessionGenerationLocksForTests } from '@chatbox/core/generation'
import {
  enqueueUserMessage,
  flushMessageQueueForTests,
  messageQueueStore,
  resetMessageQueueForTests,
} from './message-queue'
import { submitNewUserMessage, submitNewUserMessageUnlocked } from './messages'

const session: Session = { id: 's', name: 'Conversation', type: 'chat', messages: [] }
const user = (): Message => ({ id: 'user', role: 'user', contentParts: [{ type: 'text', text: 'Hello' }] })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.platform.type = 'desktop'
  mocks.getSession.mockResolvedValue(session)
  mocks.insertMessage.mockResolvedValue(undefined)
})

// `busy` skips the measurement, so the request may not fit the window.
describe('pre-send compaction skipped by busy work', () => {
  it.each(['busy'] as const)('does not start generation when compaction is skipped: %s', async (reason) => {
    mocks.compaction.mockResolvedValue({ status: 'skipped', reason })
    const onUserMessageReady = vi.fn()
    await submitNewUserMessage('s', { newUserMsg: user(), needGenerating: true, onUserMessageReady })
    expect(mocks.compaction).toHaveBeenCalledWith('s', expect.objectContaining({ kind: 'automatic' }))
    expect(mocks.generate, `generation started after compaction was skipped (${reason})`).not.toHaveBeenCalled()
    expect(onUserMessageReady).not.toHaveBeenCalled()
    expect(mocks.insertMessage).not.toHaveBeenCalled()
    expect(mocks.notifySessionLockBlocked).toHaveBeenCalledWith('compaction', expect.anything())
  })

  it('reports the inserted assistant ID before generation starts', async () => {
    mocks.compaction.mockResolvedValue({ status: 'skipped', reason: 'not_needed' })
    const onAssistantMessageReady = vi.fn()
    await submitNewUserMessage('s', { newUserMsg: user(), needGenerating: true, onAssistantMessageReady })
    const id = mocks.generate.mock.calls[0][1].id
    expect(onAssistantMessageReady).toHaveBeenCalledExactlyOnceWith(id)
    expect(onAssistantMessageReady.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.insertMessage.mock.invocationCallOrder[1]
    )
    expect(onAssistantMessageReady.mock.invocationCallOrder[0]).toBeLessThan(mocks.generate.mock.invocationCallOrder[0])
  })

  it('a measured not_needed skip still sends', async () => {
    mocks.compaction.mockResolvedValue({ status: 'skipped', reason: 'not_needed' })
    await submitNewUserMessageUnlocked('s', { newUserMsg: user(), needGenerating: true })
    expect(mocks.generate).toHaveBeenCalledTimes(1)
  })

  it('a failed compaction blocks the send', async () => {
    mocks.compaction.mockResolvedValue({ status: 'failed', failure: { code: 'summary_failed', message: 'x' } })
    await expect(submitNewUserMessageUnlocked('s', { newUserMsg: user(), needGenerating: true })).rejects.toThrow()
    expect(mocks.generate).not.toHaveBeenCalled()
  })

  it.each(['busy'] as const)('keeps a queued message queued when compaction is skipped: %s', async (reason) => {
    vi.useFakeTimers()
    try {
      resetMessageQueueForTests()
      resetSessionGenerationLocksForTests()
      mocks.compaction.mockResolvedValue({ status: 'skipped', reason })
      enqueueUserMessage('s', user())
      await flushMessageQueueForTests()
      expect(mocks.generate).not.toHaveBeenCalled()
      const queue = messageQueueStore.getState().queues.s
      expect(queue?.map((item) => item.id)).toEqual(['user'])
      expect(queue?.[0]?.inFlight).toBeFalsy()
      expect(mocks.notifySessionLockBlocked).not.toHaveBeenCalled()
    } finally {
      resetMessageQueueForTests()
      vi.useRealTimers()
    }
  })
})
