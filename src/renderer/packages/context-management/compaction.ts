import {
  type CompactionRequest,
  type CompactionRunOptions,
  CompactionService,
  type CompactionServiceResult,
  getRequestOverheadBeyond,
  isAutoCompactionEnabled,
  type RequestOverheadTokens,
} from '@chatbox/core/application/context'
import type { CompactionBudget } from '@chatbox/core/application/token-estimation/math'
import { hasPendingSessionGeneration, withSessionGenerationLock } from '@chatbox/core/generation'
import type { SessionLockState } from '@chatbox/core/session/action-gates'
import { t } from 'i18next'
import { v4 as uuidv4 } from 'uuid'
import { rendererApplication } from '@/app/renderer-application'
import { getLogger } from '@/lib/utils'
import { settingsService } from '@/settings-runtime'
import { setCompactionUIState } from '@/stores/atoms/compactionAtoms'
import { getSessionLockStateNow } from '@/stores/session/action-guard'
import { getSessionAgentModeEntry } from '@/stores/session/agent-mode'
import { readConversationAnchorId, enqueueCompactionRequest, hasQueuedWork } from '@/stores/session/message-queue'
import { getSessionSettings } from '@/stores/session/session-settings'
import { readRuntimeContextWindow, resolveTokenEstimationPolicy } from '../token-estimation/policy'
import { rendererTokenEstimation } from '../token-estimation/row-history-service'
import { getCompactionContext } from './compaction-context'
import { resolveCompactionBudget } from './compaction-detector'
import { getConfiguredContextWindow, getEffectiveMaxOutputTokens } from './context-pressure'
import { generateSummaryWithStream } from './summary-generator'
const log = getLogger('compaction')

function resolveSessionCompactionBudget(
  session: SessionHeader,
  sessionSettings: SessionSettings,
  globalSettings: Settings
): CompactionBudget | null {
  const providerId = session.settings?.provider ?? globalSettings.defaultChatModel?.provider
  const modelId = session.settings?.modelId ?? globalSettings.defaultChatModel?.model
  if (!modelId) return null
  return resolveCompactionBudget(
    providerId,
    modelId,
    { compactionThreshold: globalSettings.compactionThreshold },
    getEffectiveContextWindow(globalSettings, providerId, modelId),
    getEffectiveMaxOutputTokens(globalSettings, providerId, modelId, sessionSettings.maxTokens)
  )
}

const compactionService = new CompactionService({
  sessions: {
    getSessionHeader: (sessionId) => rendererApplication.sessions.getSessionHeader(sessionId),
    getSessionContextSource: (request) => rendererApplication.sessions.getSessionContextSource(request),
    getSessionSettings: (sessionId, session) => getSessionSettings(sessionId, session),
    commitSessionCompaction: (sessionId, operation) =>
      rendererApplication.sessions.commitSessionCompaction(sessionId, operation),
  },
  settings: settingsService,
  policy: {
    async measure({ sessionId, header: session, sessionSettings, globalSettings, pendingMessage, requestOverhead }) {
      const providerId = session.settings?.provider ?? globalSettings.defaultChatModel?.provider
      const modelId = session.settings?.modelId ?? globalSettings.defaultChatModel?.model
      if (!modelId) return null

      try {
        if (providerId) {
          await refreshRuntimeContextWindow(providerId, modelId, () =>
            readRuntimeContextWindow({ ...sessionSettings, provider: providerId, modelId })
          )
        }
        const model = providerId ? { provider: providerId, modelId } : undefined
        const policy = await resolveTokenEstimationPolicy(
          { ...sessionSettings, provider: providerId, modelId },
          getSessionAgentModeEntry(sessionId, session).value === 'on'
        )
        const estimate = await rendererTokenEstimation.estimate({
          sessionId,
          constructedMessage: pendingMessage,
          model,
          maxContextMessageCount: sessionSettings.maxContextMessageCount,
          modelSupportToolUseForFile: policy.modelSupportToolUseForFile ?? false,
          sandboxMode: policy.sandboxMode,
          language: globalSettings.language,
        })
        const budget = resolveCompactionBudget(
          modelId,
          { compactionThreshold: globalSettings.compactionThreshold },
          getConfiguredContextWindow(globalSettings, providerId, modelId),
          getEffectiveMaxOutputTokens(globalSettings, providerId, modelId, sessionSettings.maxTokens)
        )
        // The estimate counts the history only; tools and every extra instruction sit outside it.
        return budget ? { tokens: estimate.totalTokens + getRequestOverheadBeyond(requestOverhead), budget } : null
      } catch (error) {
        log.warn('Failed to estimate automatic compaction input', { sessionId, error })
        return null
      }
    },
    getBudget: ({ header, sessionSettings, globalSettings }) =>
      resolveSessionCompactionBudget(header, sessionSettings, globalSettings),
    getCompactionContext(session, sessionSettings, pendingMessage) {
      return getCompactionContext(session, sessionSettings, pendingMessage)
    },
  },
  summaries: {
    generate: (input) => generateSummaryWithStream(input),
  },
  logger: {
    log(level, message, context) {
      log.log(level, message, context)
    },
  },
  createId: uuidv4,
})

export interface ManualCompactionOptions {
  force?: boolean
  prompt?: string
}

/**
 * `started` — the session was free and compression runs in the background.
 * `queued` — the request was persisted in the session queue. The remaining outcomes mean
 * the request was not accepted and the caller still holds it.
 */
export type ManualCompactionOutcome = 'started' | 'queued' | 'queue-full' | 'queue-failed'

/** `busy` — another reply, compression or queued item owns the session; the request was not accepted. */
export type TargetedCompactionOutcome = 'started' | 'busy'

export { isAutoCompactionEnabled }

export function isCompactionInProgress(sessionId: string): boolean {
  return compactionService.isInProgress(sessionId)
}

export function recordRequestOverhead(sessionId: string, overhead: RequestOverheadTokens): void {
  compactionService.recordRequestOverhead(sessionId, overhead)
}

export async function runCompactionWithUIState(
  sessionId: string,
  request: CompactionRequest,
  options: CompactionRunOptions = {}
): Promise<CompactionServiceResult> {
  return compactWithUIState(sessionId, request, options)
}

/**
 * Conversation-state checks shared by admission and the locked decision.
 * Generation turn ownership is checked separately before acquiring the lock.
 */
function canCompressNow(sessionId: string, locks: SessionLockState | null): boolean {
  if (hasQueuedWork(sessionId)) return false
  if (!locks) return true
  return !locks.anyReplyGenerating && !locks.compactionRunning && !locks.awaitingPauseDecision
}

function enqueueManualCompaction(
  sessionId: string,
  request: { prompt?: string; force?: boolean },
  conversationAnchorId?: string
): ManualCompactionOutcome {
  const result = enqueueCompactionRequest(sessionId, request, conversationAnchorId)
  if (result === 'queued') return 'queued'
  return result === 'full' ? 'queue-full' : 'queue-failed'
}

/**
 * Start a compression the user asked for, or queue it when the session is busy.
 *
 * A compression rewrites the conversation prefix, so it must not run while a
 * reply streams into the same conversation: the summary would cover a
 * half-written answer, and that reply would keep writing past the boundary the
 * summary already covers. A busy session therefore queues the request, which
 * then runs in its turn through the session queue.
 */
export async function requestManualCompaction(
  sessionId: string,
  options: ManualCompactionOptions = {}
): Promise<ManualCompactionOutcome> {
  const locks = await getSessionLockStateNow(sessionId)
  const request = { prompt: options.prompt, force: options.force === true }
  // Recorded before the lock is taken: the request is bound to the conversation
  // the user confirmed it in, not to whatever the session looks like later.
  const conversationAnchorId = await readConversationAnchorId(sessionId)
  // Accepted submissions can own the generation turn before their placeholder
  // appears. Check ownership only before acquiring our own turn.
  if (hasPendingSessionGeneration(sessionId) || !canCompressNow(sessionId, locks)) {
    return enqueueManualCompaction(sessionId, request, conversationAnchorId)
  }

  return runAcceptedCompaction(
    sessionId,
    { kind: options.force ? 'manual' : 'automatic' },
    { prompt: options.prompt },
    () => enqueueManualCompaction(sessionId, request, conversationAnchorId)
  )
}

/**
 * Compress the conversation through `targetMessageId` and place the summary right after it.
 *
 * The request names one message, so it is never queued: a later queue turn could find a different
 * conversation around it. A busy session rejects it instead.
 */
export async function requestTargetedCompaction(
  sessionId: string,
  targetMessageId: string,
  options: Pick<ManualCompactionOptions, 'prompt'> = {}
): Promise<TargetedCompactionOutcome> {
  if (hasPendingSessionGeneration(sessionId) || !canCompressNow(sessionId, await getSessionLockStateNow(sessionId))) {
    return 'busy'
  }
  return runAcceptedCompaction(
    sessionId,
    { kind: 'targeted', targetMessageId },
    { prompt: options.prompt },
    () => 'busy' as const
  )
}

/** Run an admitted compression in its own generation turn, or hand it to `whenBusy` if the session became busy. */
async function runAcceptedCompaction<Busy extends string>(
  sessionId: string,
  request: CompactionRequest,
  options: CompactionRunOptions,
  whenBusy: () => Busy
): Promise<'started' | Busy> {
  // Resolve the acceptance decision independently of the summary lifetime;
  // subsequent sends still wait for the complete generation turn.
  return new Promise((resolve, reject) => {
    let started = false
    const action = withSessionGenerationLock(sessionId, async () => {
      if (!canCompressNow(sessionId, await getSessionLockStateNow(sessionId))) {
        resolve(whenBusy())
        return
      }
      started = true
      resolve('started')
      await runCompactionWithUIState(sessionId, request, options)
    })

    void action.catch((error: unknown) => {
      if (!started) {
        reject(error)
        return
      }
      setCompactionUIState(sessionId, {
        status: 'failed',
        error: error instanceof Error ? error.message : String(error),
        retryPrompt: options.prompt,
        retryTargetMessageId: request.kind === 'targeted' ? request.targetMessageId : undefined,
      })
      log.log('error', 'Manual compaction could not run', { error })
    })
  })
}

async function compactWithUIState(
  sessionId: string,
  request: CompactionRequest,
  options: CompactionRunOptions
): Promise<CompactionServiceResult> {
  if (compactionService.isInProgress(sessionId)) return { status: 'skipped', reason: 'busy' }
  if (options.abortSignal?.aborted) return { status: 'cancelled' }
  let started = false
  const result = await compactionService.run(sessionId, request, {
    ...options,
    onStart: () => {
      started = true
      setCompactionUIState(sessionId, {
        status: 'running',
        error: null,
        streamingText: '',
        summaryMessageId: null,
      })
      options.onStart?.()
    },
    onStreamUpdate: (text) => {
      setCompactionUIState(sessionId, { streamingText: text })
      options.onStreamUpdate?.(text)
    },
  })
  if (!started) return result
  const retryTargetMessageId = request.kind === 'targeted' ? request.targetMessageId : undefined
  // The user picked this message; dropping the request silently would read as a lost tap.
  if (retryTargetMessageId && result.status === 'skipped' && result.reason === 'stale_path') {
    setCompactionUIState(sessionId, {
      status: 'failed',
      error: t('The conversation changed before the compression finished, so nothing was compressed.'),
      streamingText: '',
      summaryMessageId: null,
      retryPrompt: options.prompt,
      retryTargetMessageId,
    })
    return result
  }
  switch (result.status) {
    case 'compacted':
      setCompactionUIState(sessionId, {
        status: 'completed',
        error: null,
        streamingText: '',
        summaryMessageId: result.summaryMessageId,
      })
      break
    case 'failed':
      setCompactionUIState(sessionId, {
        status: 'failed',
        error: result.failure.message,
        streamingText: '',
        summaryMessageId: null,
        retryPrompt: options.prompt,
        retryTargetMessageId,
      })
      break
    case 'skipped':
    case 'cancelled':
      setCompactionUIState(sessionId, {
        status: 'idle',
        error: null,
        streamingText: '',
        summaryMessageId: null,
      })
      break
  }
  return result
}
