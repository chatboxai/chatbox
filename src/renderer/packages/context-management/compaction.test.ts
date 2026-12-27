vi.mock('../token-estimation/policy', () => ({
  resolveTokenEstimationPolicy: (...args: unknown[]) => resolveTokenEstimationPolicyMock(...args),
  readRuntimeContextWindow: async () => undefined,
}))
vi.mock('@/stores/session/agent-mode', () => ({ getSessionAgentModeEntry: () => ({ value: 'off' }) }))

import { SessionEventBus, SessionService, SessionWriteCoordinator } from '@chatbox/core/application/session'
import { hasPendingSessionGeneration, withSessionGenerationLock } from '@chatbox/core/generation'
import { InMemorySessionRepository } from '@chatbox/core/testing'
import { buildContext } from '@shared/context'
import { IncompleteGenerationError } from '@shared/models/errors'
import { estimateTokensForTokenizerType } from '@shared/token-estimation/tokenizer'
import type { Message, Session } from '@shared/types'
import { getDefaultStore } from 'jotai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { compactionUIStateMapAtom, getCompactionUIState } from '@/stores/atoms/compactionAtoms'

const {
  resolveTokenEstimationPolicyMock,
  generateSummaryWithStreamMock,
  getSessionHeaderMock,
  getSessionContextSourceMock,
  estimateMock,
  readConversationAnchorIdMock,
  commitSessionCompactionMock,
  getSessionSettingsMock,
  getSessionLockStateMock,
  enqueueCompactionRequestMock,
  hasQueuedWorkMock,
  getEffectiveContextWindowMock,
} = vi.hoisted(() => ({
  resolveTokenEstimationPolicyMock: vi.fn(),
  generateSummaryWithStreamMock: vi.fn(),
  getSessionHeaderMock: vi.fn(),
  getSessionContextSourceMock: vi.fn(),
  estimateMock: vi.fn(),
  readConversationAnchorIdMock: vi.fn(),
  getSessionSettingsMock: vi.fn(),
  commitSessionCompactionMock: vi.fn(),
  getSessionLockStateMock: vi.fn(),
  enqueueCompactionRequestMock: vi.fn(),
  hasQueuedWorkMock: vi.fn(),
  getEffectiveContextWindowMock: vi.fn(),
}))

vi.mock('@/app/renderer-application', () => {
  return {
    rendererApplication: {
      settings: { getSettings: () => ({ defaultChatModel: { model: 'test-model' } }) },
      sessions: {
        getSessionHeader: getSessionHeaderMock,
        getSessionContextSource: getSessionContextSourceMock,
        commitSessionCompaction: commitSessionCompactionMock,
      },
    },
  }
})
vi.mock('@/stores/session/session-settings', () => ({
  getSessionSettings: getSessionSettingsMock,
}))
vi.mock('../token-estimation/row-history-service', () => ({
  rendererTokenEstimation: { estimate: estimateMock },
}))
vi.mock('./summary-generator', () => ({ generateSummaryWithStream: generateSummaryWithStreamMock }))
vi.mock('./context-pressure', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./context-pressure')>()),
  getEffectiveContextWindow: getEffectiveContextWindowMock,
}))
vi.mock('@/stores/session/action-guard', () => ({ getSessionLockStateNow: getSessionLockStateMock }))
vi.mock('@/stores/session/message-queue', () => ({
  readConversationAnchorId: readConversationAnchorIdMock,
  enqueueCompactionRequest: enqueueCompactionRequestMock,
  hasQueuedWork: hasQueuedWorkMock,
}))

import {
  recordRequestOverhead,
  requestManualCompaction,
  requestTargetedCompaction,
  runCompactionWithUIState,
} from './compaction'
import { resolveCompactionBudget } from './compaction-detector'

let repository: InMemorySessionRepository
let sessions: SessionService

function message(id: string, overrides: Partial<Message> = {}): Message {
  return { id, role: 'assistant', contentParts: [], ...overrides }
}

function testSession(): Session {
  return {
    id: 'session-1',
    name: 'Test',
    messages: [message('u1', { role: 'user' }), message('a1')],
  }
}

beforeEach(async () => {
  vi.clearAllMocks()
  resolveTokenEstimationPolicyMock.mockResolvedValue({ sandboxMode: false, modelSupportToolUseForFile: false })
  getDefaultStore().set(compactionUIStateMapAtom, {})
  repository = new InMemorySessionRepository()
  await repository.seedSession(testSession())
  sessions = new SessionService(repository, new SessionWriteCoordinator(repository), new SessionEventBus(), {
    createId: () => 'new-session',
  })
  getSessionHeaderMock.mockImplementation((id: string) => sessions.getSessionHeader(id))
  getSessionContextSourceMock.mockImplementation((request: Parameters<SessionService['getSessionContextSource']>[0]) =>
    sessions.getSessionContextSource(request)
  )
  commitSessionCompactionMock.mockImplementation(
    (id: string, operation: Parameters<SessionService['commitSessionCompaction']>[1]) =>
      sessions.commitSessionCompaction(id, operation)
  )
  readConversationAnchorIdMock.mockImplementation(
    async (id: string) => (await repository.readSessionConversationState({ sessionId: id }))?.lastSettledMessageId
  )
  estimateMock.mockResolvedValue({ totalTokens: 0 })
  generateSummaryWithStreamMock.mockResolvedValue({ success: true, summary: 'Summary' })
  getSessionSettingsMock.mockResolvedValue({ provider: 'chatbox-ai', modelId: 'test-model' })
  getSessionLockStateMock.mockResolvedValue({
    generatingReplyCount: 0,
    anyReplyGenerating: false,
    compactionRunning: false,
    awaitingPauseDecision: false,
  })
  hasQueuedWorkMock.mockReturnValue(false)
  getEffectiveContextWindowMock.mockReturnValue(undefined)
  enqueueCompactionRequestMock.mockReturnValue('queued')
})

afterEach(async () => {
  await vi.waitFor(() => expect(hasPendingSessionGeneration('session-1')).toBe(false))
  sessions.dispose()
})

describe('runCompactionWithUIState', () => {
  it('decides with one estimate, plans from a separate row context, then measures the compacted size', async () => {
    const estimate = estimateMock.mockResolvedValueOnce({ totalTokens: 1_000_000 })
    getSessionSettingsMock.mockResolvedValue({
      provider: 'chatbox-ai',
      modelId: 'test-model',
      maxContextMessageCount: 20,
    })
    generateSummaryWithStreamMock.mockResolvedValueOnce({ success: true, summary: 'Summary' })
    const states: string[] = []
    const unsubscribe = getDefaultStore().sub(compactionUIStateMapAtom, () =>
      states.push(getCompactionUIState('session-1').status)
    )
    try {
      const result = await runCompactionWithUIState('session-1', { kind: 'automatic' })
      expect(result.status).toBe('compacted')
      expect(estimate).toHaveBeenCalledTimes(2)
      expect(estimate.mock.calls[1][0]).toMatchObject({ constructedMessage: undefined })
      expect(getSessionHeaderMock).toHaveBeenCalledTimes(3)
      expect(getSessionContextSourceMock).toHaveBeenCalledOnce()
      expect(getSessionContextSourceMock).toHaveBeenCalledWith({
        sessionId: 'session-1',
        expectedRevision: 1,
        maxContextMessageCount: 20,
        reserveCurrentInput: true,
        includePathMessageIds: true,
      })
      expect(commitSessionCompactionMock).toHaveBeenCalledOnce()
      expect(states).toEqual(['running', 'completed'])
    } finally {
      unsubscribe()
    }
  })

  it('adds the recorded tools and extra instructions to the history estimate', async () => {
    // Unknown model: 128K fallback window, 96K usable, compaction above 72K.
    // The header leaves the model unset; the estimate counts against the merged request model.
    getSessionSettingsMock.mockResolvedValue({ provider: 'openai', modelId: 'request-model' })
    estimateMock.mockResolvedValueOnce({ totalTokens: 70_000 })
    await expect(runCompactionWithUIState('session-1', { kind: 'automatic' })).resolves.toEqual({
      status: 'skipped',
      reason: 'not_needed',
    })
    expect(estimateMock).toHaveBeenCalledWith(
      expect.objectContaining({ model: { provider: 'openai', modelId: 'request-model' } })
    )

    recordRequestOverhead('session-1', { toolTokens: 2_000, extraSystemTokens: 3_000 })
    estimateMock.mockResolvedValueOnce({ totalTokens: 70_000 })
    generateSummaryWithStreamMock.mockResolvedValueOnce({ success: true, summary: 'Summary' })
    await expect(runCompactionWithUIState('session-1', { kind: 'automatic' })).resolves.toMatchObject({
      status: 'compacted',
    })
  })

  it('keeps completed feedback when a subsequent automatic run needs no compaction', async () => {
    estimateMock.mockResolvedValueOnce({ totalTokens: 0 })
    getDefaultStore().set(compactionUIStateMapAtom, {
      'session-1': { status: 'completed', error: null, streamingText: '', summaryMessageId: 'previous' },
    })
    await runCompactionWithUIState('session-1', { kind: 'automatic' })
    expect(getCompactionUIState('session-1').status).toBe('completed')
    expect(getSessionHeaderMock).toHaveBeenCalledOnce()
    expect(generateSummaryWithStreamMock).not.toHaveBeenCalled()
    expect(getSessionContextSourceMock).not.toHaveBeenCalled()
  })

  it('lets sending continue when automatic estimation cannot resolve the provider', async () => {
    resolveTokenEstimationPolicyMock.mockRejectedValueOnce(new Error('ModelProviderNotFoundError'))
    await expect(runCompactionWithUIState('session-1', { kind: 'automatic' })).resolves.toEqual({
      status: 'skipped',
      reason: 'not_needed',
    })
    expect(resolveTokenEstimationPolicyMock).toHaveBeenCalledOnce()
    expect(generateSummaryWithStreamMock).not.toHaveBeenCalled()
    expect(commitSessionCompactionMock).not.toHaveBeenCalled()
  })

  it('forwards a one-time prompt to the summary generator', async () => {
    generateSummaryWithStreamMock.mockResolvedValue({ success: true, summary: 'Summary' })
    await runCompactionWithUIState('session-1', { kind: 'manual' }, { prompt: 'Keep exact paths.' })
    expect(generateSummaryWithStreamMock).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'Keep exact paths.' }))
  })

  it('caps the summary at the summary allowance of the model the session requests use', async () => {
    getEffectiveContextWindowMock.mockReturnValue(16_384)
    // The header leaves the model unset; the merged session settings name the request model.
    getSessionSettingsMock.mockResolvedValue({ provider: 'openai', modelId: 'request-model', maxTokens: 1_024 })
    await runCompactionWithUIState('session-1', { kind: 'manual' })
    expect(getEffectiveContextWindowMock).toHaveBeenCalledWith(expect.anything(), 'openai', 'request-model')
    const budget = resolveCompactionBudget('openai', 'request-model', {}, 16_384, 1_024)
    expect(budget?.summaryAllowanceTokens).toBeLessThan(4096)
    expect(generateSummaryWithStreamMock).toHaveBeenCalledWith(
      expect.objectContaining({ summaryAllowanceTokens: budget?.summaryAllowanceTokens })
    )
  })

  it('keeps the custom prompt of a failed compaction for its retry', async () => {
    generateSummaryWithStreamMock.mockResolvedValue({ success: false, error: new Error('Network error') })
    await runCompactionWithUIState('session-1', { kind: 'manual' }, { prompt: 'Keep exact paths.' })
    expect(getCompactionUIState('session-1')).toMatchObject({
      status: 'failed',
      error: 'Network error',
      retryPrompt: 'Keep exact paths.',
    })
  })

  it.each([
    [
      'content-filter',
      'Summary generation was interrupted by the provider’s content safety filter. Try again or switch to another model.',
    ],
    ['error', 'Summary generation was interrupted by an error. Please try again.'],
  ] as const)('keeps the conversation and explains a summary that stopped with %s', async (finishReason, message) => {
    generateSummaryWithStreamMock.mockResolvedValueOnce({
      success: false,
      error: new IncompleteGenerationError(finishReason),
    })

    await runCompactionWithUIState('session-1', { kind: 'manual' })

    expect(getCompactionUIState('session-1')).toMatchObject({ status: 'failed', error: message })
    expect(commitSessionCompactionMock).not.toHaveBeenCalled()
  })

  it('keeps long-history compaction within the normal send window', async () => {
    const oldText = ' historical'.repeat(100_001)
    const textTokenCounts = new Map<string, number>([[oldText, estimateTokensForTokenizerType(oldText, 'default')]])
    const countInputTokens = (messages: Message[]) =>
      messages.reduce(
        (total, message) =>
          total +
          message.contentParts.reduce((subtotal, part) => {
            if (part.type !== 'text') return subtotal
            const count = textTokenCounts.get(part.text) ?? estimateTokensForTokenizerType(part.text, 'default')
            textTokenCounts.set(part.text, count)
            return subtotal + count
          }, 0),
        0
      )
    const session: Session = {
      ...testSession(),
      settings: { provider: 'openai', modelId: 'test-model', maxContextMessageCount: 4 },
      messages: [
        ...Array.from({ length: 12 }, (_, index) =>
          message(`old-${index}`, {
            role: index % 2 === 0 ? 'user' : 'assistant',
            contentParts: [{ type: 'text', text: oldText }],
          })
        ),
        ...Array.from({ length: 4 }, (_, index) =>
          message(`recent-${index}`, {
            role: index % 2 === 0 ? 'user' : 'assistant',
            contentParts: [{ type: 'text', text: `recent ${index}` }],
          })
        ),
      ],
    }
    const pending = message('pending', { role: 'user', contentParts: [{ type: 'text', text: 'next question' }] })
    const sendContext = await buildContext([...session.messages, pending], {
      attachmentResolver: { read: async () => null },
      maxContextMessageCount: 4,
    })
    expect(countInputTokens(session.messages)).toBeGreaterThan(1_000_000)
    expect(countInputTokens(sendContext)).toBeLessThan(100)
    await repository.seedSession(session)
    getSessionSettingsMock.mockResolvedValue(session.settings)
    let summarizedMessages: Message[] = []
    generateSummaryWithStreamMock.mockImplementation(({ messages }: { messages: Message[] }) => {
      summarizedMessages = messages
      if (countInputTokens(messages) > 1_000_000) {
        return {
          success: false,
          error: new Error('InternalError.Algo.InvalidParameter: Range of input length should be [1, 1000000]'),
        }
      }
      return Promise.resolve({ success: true, summary: 'Summary' })
    })
    const result = await runCompactionWithUIState(session.id, { kind: 'manual' })
    expect(result, `Summary input tokens (cl100k_base): ${countInputTokens(summarizedMessages)}`).toMatchObject({
      status: 'compacted',
    })
    expect(countInputTokens(summarizedMessages)).toBe(12)
    expect(summarizedMessages).toEqual(sendContext.filter((message) => message.id !== pending.id))
    expect(getCompactionUIState(session.id).status).toBe('completed')
  })

  it('keeps the running UI state when a duplicate request arrives mid-stream', async () => {
    let resolveSummary: (value: { success: boolean; summary: string }) => void = () => {}
    generateSummaryWithStreamMock.mockReturnValue(
      new Promise((resolve) => {
        resolveSummary = resolve
      })
    )

    const first = runCompactionWithUIState('session-1', { kind: 'manual' })
    await vi.waitFor(() => {
      expect(getCompactionUIState('session-1').status).toBe('running')
      expect(generateSummaryWithStreamMock).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session-1' }))
    })

    // e.g. the manual Compress modal confirmed while auto-compaction streams
    const duplicate = await runCompactionWithUIState('session-1', { kind: 'manual' })

    expect(duplicate).toMatchObject({ status: 'skipped', reason: 'busy' })
    // The duplicate must not reset the owner's UI state: fork switching stays
    // locked while the summary is still streaming.
    expect(getCompactionUIState('session-1').status).toBe('running')

    resolveSummary({ success: true, summary: 'summary text' })
    const result = await first

    expect(result).toMatchObject({ status: 'compacted' })
    expect(getCompactionUIState('session-1')).toMatchObject({
      status: 'completed',
      summaryMessageId: expect.any(String),
    })
  })
})

describe('requestManualCompaction', () => {
  const idleLocks = {
    generatingReplyCount: 0,
    anyReplyGenerating: false,
    compactionRunning: false,
    awaitingPauseDecision: false,
  }

  it('compacts in the background without holding the caller for the whole summary', async () => {
    let finishSummary = () => {}
    generateSummaryWithStreamMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishSummary = () => resolve({ success: true, summary: 'Summary' })
        })
    )

    // The modal closes on this answer, so it must arrive before the summary does.
    await expect(requestManualCompaction('session-1', { force: true, prompt: 'Keep paths.' })).resolves.toBe('started')

    expect(enqueueCompactionRequestMock).not.toHaveBeenCalled()
    await vi.waitFor(() =>
      expect(generateSummaryWithStreamMock).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'session-1', prompt: 'Keep paths.' })
      )
    )
    expect(hasPendingSessionGeneration('session-1')).toBe(true)
    const nextGeneration = vi.fn(async () => {})
    const nextTurn = withSessionGenerationLock('session-1', nextGeneration)
    await Promise.resolve()
    expect(nextGeneration).not.toHaveBeenCalled()
    finishSummary()
    await nextTurn
    expect(nextGeneration).toHaveBeenCalledOnce()
    expect(hasPendingSessionGeneration('session-1')).toBe(false)
  })

  it('queues when a reply wins the lock between the check and the run', async () => {
    getSessionLockStateMock
      .mockResolvedValueOnce(idleLocks)
      .mockResolvedValueOnce({ ...idleLocks, anyReplyGenerating: true })

    await expect(requestManualCompaction('session-1', { force: true, prompt: 'Keep paths.' })).resolves.toBe('queued')

    expect(generateSummaryWithStreamMock).not.toHaveBeenCalled()
    expect(enqueueCompactionRequestMock).toHaveBeenCalledWith('session-1', { prompt: 'Keep paths.', force: true }, 'a1')
  })

  it('queues instead of waiting out a submission that has no placeholder yet', async () => {
    let finishSubmission = () => {}
    const submission = withSessionGenerationLock(
      'session-1',
      () =>
        new Promise<void>((resolve) => {
          finishSubmission = resolve
        })
    )
    try {
      await expect(requestManualCompaction('session-1', { force: true })).resolves.toBe('queued')
      expect(generateSummaryWithStreamMock).not.toHaveBeenCalled()
      expect(enqueueCompactionRequestMock).toHaveBeenCalledOnce()
    } finally {
      finishSubmission()
      await submission
    }
  })

  it('rejects a failed acceptance decision so the caller can retain its input', async () => {
    getSessionLockStateMock.mockResolvedValueOnce(idleLocks).mockRejectedValueOnce(new Error('session read failed'))

    await expect(requestManualCompaction('session-1', { force: true })).rejects.toThrow('session read failed')
    expect(generateSummaryWithStreamMock).not.toHaveBeenCalled()
    expect(hasPendingSessionGeneration('session-1')).toBe(false)
  })

  it('reports context read failures after acceptance in the compaction status', async () => {
    getSessionContextSourceMock.mockRejectedValueOnce(new Error('context unavailable'))
    await expect(requestManualCompaction('session-1', { force: true })).resolves.toBe('started')
    await vi.waitFor(() => expect(hasPendingSessionGeneration('session-1')).toBe(false))
    expect(getCompactionUIState('session-1')).toMatchObject({ status: 'failed', error: 'context unavailable' })
    expect(commitSessionCompactionMock).not.toHaveBeenCalled()
  })

  it.each([
    ['full', 'queue-full'],
    ['persist-failed', 'queue-failed'],
  ])('returns %s rejection from the locked acceptance decision', async (enqueueResult, outcome) => {
    getSessionLockStateMock
      .mockResolvedValueOnce(idleLocks)
      .mockResolvedValueOnce({ ...idleLocks, anyReplyGenerating: true })
    enqueueCompactionRequestMock.mockReturnValue(enqueueResult)

    await expect(requestManualCompaction('session-1', { force: true, prompt: 'Keep paths.' })).resolves.toBe(outcome)
    expect(enqueueCompactionRequestMock).toHaveBeenCalledWith('session-1', { force: true, prompt: 'Keep paths.' }, 'a1')
    expect(generateSummaryWithStreamMock).not.toHaveBeenCalled()
  })

  it.each([
    ['a streaming reply', { ...idleLocks, anyReplyGenerating: true }],
    ['a running summary', { ...idleLocks, compactionRunning: true }],
    ['a tool call waiting for a decision', { ...idleLocks, awaitingPauseDecision: true }],
  ])('queues instead of summarizing during %s', async (_case, locks) => {
    getSessionLockStateMock.mockResolvedValue(locks)

    await expect(requestManualCompaction('session-1', { force: true, prompt: 'Keep paths.' })).resolves.toBe('queued')

    expect(generateSummaryWithStreamMock).not.toHaveBeenCalled()
    expect(enqueueCompactionRequestMock).toHaveBeenCalledWith('session-1', { prompt: 'Keep paths.', force: true }, 'a1')
  })

  it('queues behind work the session already accepted', async () => {
    hasQueuedWorkMock.mockReturnValue(true)

    await expect(requestManualCompaction('session-1', { force: true })).resolves.toBe('queued')

    expect(generateSummaryWithStreamMock).not.toHaveBeenCalled()
  })

  it.each([
    ['a full queue', 'full', 'queue-full'],
    ['a queue that cannot persist the request', 'persist-failed', 'queue-failed'],
  ])('reports %s without accepting the request', async (_case, enqueueResult, outcome) => {
    hasQueuedWorkMock.mockReturnValue(true)
    enqueueCompactionRequestMock.mockReturnValue(enqueueResult)

    await expect(requestManualCompaction('session-1', { force: true })).resolves.toBe(outcome)

    expect(generateSummaryWithStreamMock).not.toHaveBeenCalled()
  })
})

describe('requestTargetedCompaction', () => {
  const idleLocks = {
    generatingReplyCount: 0,
    anyReplyGenerating: false,
    compactionRunning: false,
    awaitingPauseDecision: false,
  }

  it('summarizes through the target and places the summary right after it', async () => {
    await expect(requestTargetedCompaction('session-1', 'u1', { prompt: 'Keep paths.' })).resolves.toBe('started')

    await vi.waitFor(() => expect(getCompactionUIState('session-1').status).toBe('completed'))
    expect(generateSummaryWithStreamMock).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'Keep paths.' }))
    const summaryId = getCompactionUIState('session-1').summaryMessageId
    expect(repository.inspectSession('session-1')?.messages.map((m) => m.id)).toEqual(['u1', summaryId, 'a1'])
    expect(enqueueCompactionRequestMock).not.toHaveBeenCalled()
  })

  it.each([
    ['a streaming reply', { ...idleLocks, anyReplyGenerating: true }],
    ['a running summary', { ...idleLocks, compactionRunning: true }],
    ['a tool call waiting for a decision', { ...idleLocks, awaitingPauseDecision: true }],
  ])('rejects instead of queueing during %s', async (_case, locks) => {
    getSessionLockStateMock.mockResolvedValue(locks)

    await expect(requestTargetedCompaction('session-1', 'u1')).resolves.toBe('busy')

    expect(generateSummaryWithStreamMock).not.toHaveBeenCalled()
    expect(enqueueCompactionRequestMock).not.toHaveBeenCalled()
  })

  it('rejects when a reply wins the lock between the check and the run', async () => {
    getSessionLockStateMock
      .mockResolvedValueOnce(idleLocks)
      .mockResolvedValueOnce({ ...idleLocks, anyReplyGenerating: true })

    await expect(requestTargetedCompaction('session-1', 'u1')).resolves.toBe('busy')
    expect(generateSummaryWithStreamMock).not.toHaveBeenCalled()
  })

  it('reports a target that disappeared and keeps it for the retry', async () => {
    await expect(requestTargetedCompaction('session-1', 'deleted', { prompt: 'Keep paths.' })).resolves.toBe('started')

    await vi.waitFor(() => expect(getCompactionUIState('session-1').status).toBe('failed'))
    expect(getCompactionUIState('session-1')).toMatchObject({
      retryPrompt: 'Keep paths.',
      retryTargetMessageId: 'deleted',
    })
    expect(generateSummaryWithStreamMock).not.toHaveBeenCalled()
    expect(repository.inspectSession('session-1')?.messages.map((m) => m.id)).toEqual(['u1', 'a1'])
  })

  it('keeps the target of a failed summary for the retry', async () => {
    generateSummaryWithStreamMock.mockResolvedValue({ success: false, error: new Error('provider down') })

    await expect(requestTargetedCompaction('session-1', 'u1')).resolves.toBe('started')

    await vi.waitFor(() => expect(getCompactionUIState('session-1').status).toBe('failed'))
    expect(getCompactionUIState('session-1')).toMatchObject({ error: 'provider down', retryTargetMessageId: 'u1' })
    expect(repository.inspectSession('session-1')?.messages.map((m) => m.id)).toEqual(['u1', 'a1'])
  })

  it('clears the retry target once a conversation compression fails', async () => {
    generateSummaryWithStreamMock.mockResolvedValue({ success: false, error: new Error('provider down') })
    await requestTargetedCompaction('session-1', 'u1')
    await vi.waitFor(() => expect(getCompactionUIState('session-1').status).toBe('failed'))

    await requestManualCompaction('session-1', { force: true })

    await vi.waitFor(() => expect(hasPendingSessionGeneration('session-1')).toBe(false))
    expect(getCompactionUIState('session-1')).toMatchObject({ status: 'failed', retryTargetMessageId: undefined })
  })
})
