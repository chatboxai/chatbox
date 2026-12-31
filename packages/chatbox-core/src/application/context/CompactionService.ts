import { collectCompactedAttachments } from '@shared/context/attachments'
import { projectContextMessagesForModel } from '@shared/context/model-projection'
import { flattenToolCallPartsToText } from '@shared/context/tool-flatten'
import {
  ApiError,
  ChatboxAIAPIError,
  isContextLengthError,
  MidStreamApiError,
  NetworkError,
  NonReplayableRequestError,
} from '@shared/models/errors'
import { getTokenizerType } from '@shared/token-estimation/tokenizer'
import type { LoggerPort, SettingsRepositoryPort } from '../../ports'
import type { SessionContextRepositoryPort, SessionContextSource } from '../../ports/session-context-source'
import type { SessionHeaderRead } from '../../ports/session-row-repository'
import { SessionRowConflictError } from '../../ports/session-row-store'
import type { SessionCompactionOperation } from '../../ports/session-structure-command'
import type { Message, SessionHeader, SessionSettings, Settings } from '../../types'
import { type CompactionBudget, estimateTokensBySampling, shouldCompactAtTokens } from '../token-estimation/math'
import type { TokenEstimationModel } from '../token-estimation/TokenEstimationService'
import { createCompactionPlan } from './compaction-plan'
import { CompactionProgress } from './compaction-progress'
import { halvedSummaryLimit, selectSummarySegment } from './compaction-segment'
import { estimateSummaryInputTokens } from './compaction-summary'
import type {
  CompactionCoverage,
  CompactionFailureCode,
  CompactionRequest,
  CompactionRunOptions,
  CompactionServiceResult,
} from './compaction-types'

export interface CompactionSessionPort extends SessionContextRepositoryPort {
  getSessionHeader(sessionId: string): Promise<SessionHeaderRead | null>
  getSessionSettings(sessionId: string, header: SessionHeader): Promise<SessionSettings>
  commitSessionCompaction(
    sessionId: string,
    operation: SessionCompactionOperation
  ): Promise<{ applied: boolean; revision: number }>
}

/** What the last request sent outside the conversation history. */
export interface RequestOverheadTokens {
  /** Tool definitions, which no message carries. */
  toolTokens: number
  /**
   * System instructions beyond the session's own system messages: agent
   * instructions, memory, knowledge base.
   */
  extraSystemTokens: number
}

/**
 * Overhead a pre-send estimate adds to its history count. An estimate that
 * already counted some host instructions passes them so they are not counted twice.
 */
export function getRequestOverheadBeyond(
  overhead: RequestOverheadTokens,
  countedInstructions = '',
  model?: TokenEstimationModel
): number {
  const counted = countedInstructions ? estimateTokensBySampling(countedInstructions, getTokenizerType(model)) : 0
  return overhead.toolTokens + Math.max(0, overhead.extraSystemTokens - counted)
}

export interface CompactionPressure {
  /** Estimated request size: context, pending input and request overhead. */
  tokens: number
  budget: CompactionBudget
}

export interface CompactionPolicyPort {
  /** Null when the session has no measurable request or model window. */
  measure(input: {
    sessionId: string
    header: SessionHeader
    sessionSettings: SessionSettings
    globalSettings: Settings
    pendingMessage?: Message
    /** Request tokens outside the conversation (tool definitions, extra instructions) seen on the last request. */
    requestOverhead: RequestOverheadTokens
  }): Promise<CompactionPressure | null>
  /** The session model's budget, without measuring the request. Null when the model window is unknown. */
  getBudget(input: {
    header: SessionHeader
    sessionSettings: SessionSettings
    globalSettings: Settings
  }): CompactionBudget | null
  /**
   * The host's send-context selection, including its message-count limit.
   * The summary covers this window through its latest eligible message;
   * persisted history remains available in the conversation.
   */
  getCompactionContext(
    source: SessionContextSource,
    sessionSettings: SessionSettings,
    pendingMessage?: Message
  ): Message[] | Promise<Message[]>
}

export type CompactionSummaryGenerationInfo = Pick<
  Message,
  'aiProvider' | 'aiProviderName' | 'model' | 'modelId' | 'usage' | 'finishReason'
>

function resolveCompactionSettings(settings: SessionSettings, globalSettings: Settings) {
  const current =
    settings.provider && settings.modelId
      ? { provider: settings.provider, model: settings.modelId }
      : globalSettings.defaultChatModel
  if (!current?.provider || !current.model) return undefined
  return { ...settings, provider: current.provider, modelId: current.model }
}

function isSummaryOverflow(error?: Error): boolean {
  if (
    !error ||
    error instanceof NetworkError ||
    error instanceof ChatboxAIAPIError ||
    error instanceof MidStreamApiError ||
    error instanceof NonReplayableRequestError ||
    error.name === 'AbortError'
  )
    return false
  if (error instanceof ApiError && error.statusCode && [401, 402, 403, 408, 429, 504].includes(error.statusCode))
    return false
  const code = error instanceof ApiError ? error.providerCode : undefined
  const detail = error instanceof ApiError ? error.responseBody : undefined
  const rateOrQuota = /rate[ _-]?limit|tokens? per minute|\btpm\b|quota|daily token limit|每日额度|余额不足/i
  const fields = [code, error.message, detail]
  if (fields.some((field) => field && rateOrQuota.test(field))) return false
  return fields.some(isContextLengthError)
}

export interface CompactionSummaryPort {
  generate(input: {
    sessionId: string
    messages: Message[]
    sessionSettings: SessionSettings & { provider: string; modelId: string }
    language: Settings['language']
    prompt?: string
    /** Summary size the compaction planned for; the summary reply is capped at it. */
    summaryAllowanceTokens?: number
    onStreamUpdate?: (text: string) => void
    abortSignal?: AbortSignal
  }): Promise<{ success: boolean; summary?: string; error?: Error; generationInfo?: CompactionSummaryGenerationInfo }>
}

export interface CompactionServiceOptions {
  sessions: CompactionSessionPort
  settings: Pick<SettingsRepositoryPort, 'getSettings'>
  policy: CompactionPolicyPort
  summaries: CompactionSummaryPort
  logger?: LoggerPort
  createId: () => string
  now?: () => number
  /** Shared with host action guards; the service creates its own when omitted. */
  progress?: CompactionProgress
}

export function isAutoCompactionEnabled(sessionSettings?: SessionSettings, globalSettings?: Settings): boolean {
  if (sessionSettings?.autoCompaction !== undefined) {
    return sessionSettings.autoCompaction
  }
  return globalSettings?.autoCompaction ?? true
}

/** Per-session request facts are kept for recently active sessions only. */
const SESSION_FACT_LIMIT = 256
const MAX_GENERATION_CONTEXT_READS = 3

interface CompactionModel {
  sessionSettings: SessionSettings & { provider: string; modelId: string }
  budget: CompactionBudget | null
}

const NO_REQUEST_OVERHEAD: RequestOverheadTokens = { toolTokens: 0, extraSystemTokens: 0 }

/** The context a compaction left: valid only while the active path still ends past that summary. */
interface CompactedSize {
  tokens: number
  threadId: string
  summaryMessageId: string | undefined
  usableTokens: number
}

function remember<T>(map: Map<string, T>, sessionId: string, value: T): void {
  map.delete(sessionId)
  map.set(sessionId, value)
  while (map.size > SESSION_FACT_LIMIT) map.delete(map.keys().next().value!)
}

export class CompactionService {
  private readonly progress: CompactionProgress
  private readonly now: () => number
  private readonly requestOverhead = new Map<string, RequestOverheadTokens>()
  /** Request size a conversation compaction left; the next automatic one waits for growth past it. */
  private readonly compactedSizes = new Map<string, CompactedSize>()

  constructor(private readonly options: CompactionServiceOptions) {
    this.now = options.now ?? Date.now
    this.progress = options.progress ?? new CompactionProgress()
  }

  isInProgress(sessionId: string): boolean {
    return this.progress.has(sessionId)
  }

  /** Notifies `listener` whenever a session starts or finishes compacting. */
  subscribeProgress(listener: () => void): () => void {
    return this.progress.subscribe(listener)
  }

  /**
   * Record what the last request sent outside the conversation history, so the
   * next pre-send check measures the request the model will actually receive.
   */
  recordRequestOverhead(sessionId: string, overhead: RequestOverheadTokens): void {
    const valid = (tokens: number) => Number.isFinite(tokens) && tokens >= 0
    if (!valid(overhead.toolTokens) || !valid(overhead.extraSystemTokens)) return
    remember(this.requestOverhead, sessionId, {
      toolTokens: Math.ceil(overhead.toolTokens),
      extraSystemTokens: Math.ceil(overhead.extraSystemTokens),
    })
  }

  async needsCompaction(sessionId: string, pendingMessage?: Message): Promise<boolean> {
    const read = await this.options.sessions.getSessionHeader(sessionId)
    const session = read?.header
    if (!session) return false

    const globalSettings = this.options.settings.getSettings()
    if (!isAutoCompactionEnabled(session.settings, globalSettings)) return false

    const pressure = await this.measure(sessionId, session, globalSettings, pendingMessage)
    if (!pressure) return false
    // Another thread or fork, or a different model window, starts without the earlier baseline.
    const compacted = this.compactedSizes.get(sessionId)
    const baseline =
      compacted &&
      compacted.threadId === read.activeThreadId &&
      compacted.summaryMessageId === read.summary.lastSummaryMessageId &&
      compacted.usableTokens === pressure.budget.usableTokens
        ? compacted.tokens
        : undefined
    return shouldCompactAtTokens(pressure.budget, pressure.tokens, baseline)
  }

  private async measure(
    sessionId: string,
    session: SessionHeader,
    globalSettings: Settings,
    pendingMessage?: Message
  ): Promise<CompactionPressure | null> {
    const sessionSettings = await this.options.sessions.getSessionSettings(sessionId, session)
    if (!(sessionSettings.modelId ?? globalSettings.defaultChatModel?.model)) return null
    return this.options.policy.measure({
      sessionId,
      header: session,
      sessionSettings,
      globalSettings,
      pendingMessage,
      requestOverhead: this.requestOverhead.get(sessionId) ?? NO_REQUEST_OVERHEAD,
    })
  }

  /** Remember the size a conversation compaction left, for the next automatic decision. */
  private async recordCompactedSize(sessionId: string, request: CompactionRequest): Promise<void> {
    this.compactedSizes.delete(sessionId)
    // A generation compaction measures the live request itself; the next turn starts fresh.
    if (request.kind === 'generation') return
    try {
      const read = await this.options.sessions.getSessionHeader(sessionId)
      if (!read) return
      const pressure = await this.measure(sessionId, read.header, this.options.settings.getSettings())
      if (pressure) {
        remember(this.compactedSizes, sessionId, {
          tokens: pressure.tokens,
          threadId: read.activeThreadId,
          summaryMessageId: read.summary.lastSummaryMessageId,
          usableTokens: pressure.budget.usableTokens,
        })
      }
    } catch (error) {
      try {
        await this.options.logger?.log('warn', 'Failed to measure the compacted conversation', { sessionId, error })
      } catch {
        // Diagnostics must never change the successful compaction outcome.
      }
    }
  }

  async run(
    sessionId: string,
    request: CompactionRequest,
    options: CompactionRunOptions = {}
  ): Promise<CompactionServiceResult> {
    if (this.progress.has(sessionId)) {
      return { status: 'skipped', reason: 'busy' }
    }
    if (options.abortSignal?.aborted) return { status: 'cancelled' }
    if (request.kind === 'automatic' && !(await this.needsCompaction(sessionId, request.pendingMessage))) {
      return { status: 'skipped', reason: 'not_needed' }
    }
    if (this.progress.has(sessionId)) {
      return { status: 'skipped', reason: 'busy' }
    }

    if (options.abortSignal?.aborted) return { status: 'cancelled' }
    this.progress.set(sessionId, true)
    try {
      options.onStart?.()
      const globalSettings = this.options.settings.getSettings()
      const prompt = options.prompt?.trim() || globalSettings.compactionPrompt
      let model: CompactionModel | undefined
      let retryLimit = Number.POSITIVE_INFINITY
      const committedBoundaries = new Set<string>()
      let createdAt = 0
      // A history longer than one summary request fits is compacted front segment by front segment:
      // each segment's summary is committed after its last message, and the next segment starts from it.
      for (;;) {
        const snapshot = await this.readCompactionContext(
          sessionId,
          request,
          globalSettings,
          model,
          options.abortSignal
        )
        if (snapshot.status !== 'ready') return snapshot
        model = snapshot.model
        const { sessionSettings, budget } = model
        const { source, sourceRequest } = snapshot

        const planned = await createCompactionPlan(source, request, (context, pendingMessage) =>
          this.options.policy.getCompactionContext(context, sessionSettings, pendingMessage)
        )
        if (planned.status !== 'ready') return planned
        const { plan } = planned
        const flattened = flattenToolCallPartsToText(plan.messages)
        const segment = Number.isFinite(retryLimit)
          ? selectSummarySegment(flattened, retryLimit)
          : { messages: flattened, boundaryIndex: plan.messages.length - 1 }
        if (!segment) return this.failure('too_long', 'Nothing in the conversation fits one summary request')
        const isLast = segment.boundaryIndex === plan.messages.length - 1
        const boundaryMessageId = plan.messages[segment.boundaryIndex].id
        // Each committed segment moves the next one past its boundary.
        if (committedBoundaries.has(boundaryMessageId)) throw new Error('Compaction segment did not advance')
        if (committedBoundaries.size > 0 || !isLast) {
          const remaining = flattened
            .slice(segment.boundaryIndex + 1)
            .reduce((sum, message) => sum + estimateSummaryInputTokens(message), 0)
          // Later segments also carry the previous summary.
          const perSegment = Math.max(1, retryLimit - (budget?.summaryAllowanceTokens ?? 0))
          options.onSegment?.({
            index: committedBoundaries.size + 1,
            estimatedCount:
              committedBoundaries.size + 1 + (isLast ? 0 : Math.max(1, Math.ceil(remaining / perSegment))),
          })
        }
        if (options.abortSignal?.aborted) return { status: 'cancelled' }
        const summaryResult = await this.options.summaries.generate({
          sessionId,
          messages: projectContextMessagesForModel(segment.messages, {
            language: globalSettings.language,
            purpose: 'summarize',
          }),
          sessionSettings,
          language: globalSettings.language,
          prompt,
          summaryAllowanceTokens: budget?.summaryAllowanceTokens,
          onStreamUpdate: options.onStreamUpdate,
          abortSignal: options.abortSignal,
        })
        if (options.abortSignal?.aborted) {
          return { status: 'cancelled' }
        }
        if (!summaryResult.success || !summaryResult.summary) {
          if (isSummaryOverflow(summaryResult.error)) {
            const nextLimit = halvedSummaryLimit(segment.messages)
            if (nextLimit !== undefined && nextLimit < retryLimit) {
              retryLimit = nextLimit
              continue
            }
          }
          return this.failure(
            'summary_failed',
            summaryResult.error?.message ?? 'Failed to generate summary',
            summaryResult.error
          )
        }

        const pathEnd = plan.pathMessageIds.indexOf(boundaryMessageId)
        if (pathEnd === -1) throw new Error('Compaction boundary is outside its causal path')
        const pathMessageIds = isLast ? plan.pathMessageIds : plan.pathMessageIds.slice(0, pathEnd + 1)
        const coverage: CompactionCoverage = isLast ? plan.coverage : { kind: 'targeted', boundaryMessageId }
        const attachments = collectCompactedAttachments(plan.messages.slice(0, segment.boundaryIndex + 1))
        const summaryMessage: Message = {
          id: this.options.createId(),
          role: 'assistant',
          contentParts: [{ type: 'text', text: summaryResult.summary }],
          timestamp: this.now(),
          ...summaryResult.generationInfo,
          isSummary: true,
          ...attachments,
        }

        // Context applies the compaction point created last, so segment points must be strictly ordered.
        createdAt = Math.max(this.now(), createdAt + 1)
        let revision: number
        try {
          if (options.abortSignal?.aborted) {
            return { status: 'cancelled' }
          }
          const commit = await this.options.sessions.commitSessionCompaction(sessionId, {
            action: 'compaction-commit',
            threadId: plan.threadId,
            summary: summaryMessage,
            coverage,
            pathMessageIds,
            createdAt,
            abortSignal: options.abortSignal,
          })
          revision = commit.revision
          if (!commit.applied) {
            if (options.abortSignal?.aborted) return { status: 'cancelled' }
            if (!isLast && (await this.pathUnchanged(sourceRequest, pathMessageIds))) {
              return this.failure(
                'branch_conflict',
                'Another branch below this point already has a compaction point, so the history cannot be compacted in segments'
              )
            }
            await this.logAbandonedCompaction(sessionId, boundaryMessageId)
            return { status: 'skipped', reason: 'stale_path' }
          }
        } catch (error) {
          return this.failure('update_failed', error instanceof Error ? error.message : String(error), error)
        }
        if (!isLast) {
          retryLimit = Number.POSITIVE_INFINITY
          committedBoundaries.add(boundaryMessageId)
          continue
        }

        await this.recordCompactedSize(sessionId, request)

        return {
          status: 'compacted',
          summaryMessageId: summaryMessage.id,
          summary: summaryResult.summary,
          attachments,
          coverage,
          revision,
        }
      }
    } catch (error) {
      return this.failure('update_failed', error instanceof Error ? error.message : String(error), error)
    } finally {
      this.progress.set(sessionId, false)
    }
  }

  // A running turn can advance the session during either the header or the context read.
  // Keep the retry boundary before planning, requesting a summary or writing it back.
  private async readCompactionContext(
    sessionId: string,
    request: CompactionRequest,
    globalSettings: Settings,
    previousModel: CompactionModel | undefined,
    signal?: AbortSignal
  ) {
    for (let attempt = 1; ; attempt++) {
      if (signal?.aborted) return { status: 'cancelled' } as const
      let read: SessionHeaderRead | null | undefined
      try {
        read = await this.options.sessions.getSessionHeader(sessionId)
        if (!read) return this.failure('session_not_found', 'Session not found')
        let model = previousModel
        if (!model || attempt > 1) {
          const sessionSettings = resolveCompactionSettings(
            await this.options.sessions.getSessionSettings(sessionId, read.header),
            globalSettings
          )
          if (!sessionSettings) return { status: 'skipped', reason: 'no_model' } as const
          const budget = this.options.policy.getBudget({ header: read.header, sessionSettings, globalSettings })
          model = { sessionSettings, budget }
        }

        const sourceRequest = {
          sessionId,
          expectedRevision: read.revision,
          maxContextMessageCount: model.sessionSettings.maxContextMessageCount,
          reserveCurrentInput: true,
          // The commit is fenced on the whole causal path.
          includePathMessageIds: true,
          ...(request.kind === 'generation' ? { targetMessageId: request.targetMessageId } : {}),
          ...(request.kind === 'targeted' ? { targetMessageId: request.targetMessageId, includeTarget: true } : {}),
        }
        const source =
          request.kind === 'targeted'
            ? // A target deleted or moved since the user picked it cannot be read on its path.
              await this.options.sessions.getSessionContextSource(sourceRequest).catch(() => undefined)
            : await this.options.sessions.getSessionContextSource(sourceRequest)
        if (source === undefined) return { status: 'skipped', reason: 'stale_path' } as const
        if (!source) return this.failure('session_not_found', 'Session not found')
        return { status: 'ready', model, source, sourceRequest } as const
      } catch (error) {
        if (request.kind !== 'generation' || !(error instanceof SessionRowConflictError)) throw error
        if (signal?.aborted) return { status: 'cancelled' } as const
        if (
          attempt >= MAX_GENERATION_CONTEXT_READS ||
          error.sessionId !== sessionId ||
          error.expectedRevision === null ||
          (read && error.expectedRevision !== read.revision) ||
          error.actualRevision === null ||
          error.actualRevision <= error.expectedRevision
        )
          throw error
      }
    }
  }

  private failure(code: CompactionFailureCode, message: string, cause?: unknown): CompactionServiceResult {
    return { status: 'failed', failure: { code, message, cause } }
  }

  /** Whether the path through a segment boundary still reads as it did when the segment was planned. */
  private async pathUnchanged(
    request: Parameters<CompactionSessionPort['getSessionContextSource']>[0],
    pathMessageIds: readonly string[]
  ): Promise<boolean> {
    const source = await this.options.sessions
      .getSessionContextSource({ ...request, expectedRevision: undefined })
      .catch(() => null)
    const current = source?.pathMessageIds
    return !!current && pathMessageIds.every((id, index) => current[index] === id)
  }

  private async logAbandonedCompaction(sessionId: string, boundaryMessageId: string): Promise<void> {
    try {
      await this.options.logger?.log('warn', 'Compaction path changed during summary streaming; compaction abandoned', {
        sessionId,
        boundaryMessageId,
      })
    } catch {
      // Diagnostics must never change the successful, non-compacted outcome.
    }
  }
}
