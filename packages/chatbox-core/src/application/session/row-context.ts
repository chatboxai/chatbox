import { type ContextSelectionEntry, selectContextEntries } from '@shared/context/builder'
import { findLatestApplicableCompactionPoint } from '@shared/context/compaction-points'
import { hasContentFromQuotaInterruptedReply, isContextEligibleMessage } from '@shared/context/message-eligibility'
import { orderSteeredMessagesForModel } from '@shared/utils/message'
import type {
  SessionContextBeforeTarget,
  SessionContextRequest,
  SessionContextSource,
} from '../../ports/session-context-source'
import type {
  SessionContextPathEntry,
  SessionContextWindow,
  SessionKnownMessageMetadata,
  SessionMessageRelationsCursor,
} from '../../ports/session-row-relations'
import { SessionRowConflictError, type SessionRowStorePort } from '../../ports/session-row-store'
import {
  SESSION_TOKEN_PAGE_BYTES,
  SESSION_TOKEN_PAGE_MESSAGES,
  type SessionTokenCacheEntry,
} from '../../ports/session-token-cache'
import type {
  SessionTokenPage,
  SessionTokenPageRequest,
  SessionTokenPlan,
  SessionTokenPlanRequest,
} from '../../ports/session-token-source'
import { rowPathFacts } from '../../session/context-path-facts'
import {
  fingerprintPathIds,
  mayHaveQuotaInterruptedContent,
  readErrorContentDecision,
} from '../../session/context-path-index'
import type { SessionRecordV2, ThreadRow } from '../../session/session-tree/types'
import type { Message, SessionHeader } from '../../types'

export function contextHeader(record: SessionRecordV2, activeThread: ThreadRow): SessionHeader {
  const {
    storageFormat: _storage,
    rowFormatVersion: _format,
    rowAuthority: _authority,
    activeThreadId: _active,
    forkCreatedAt: _forks,
    presentation: _presentation,
    contextReadProjection: _projection,
    topologyFingerprint: _fingerprint,
    ...header
  } = record
  return { ...header, threadName: activeThread.name ?? undefined }
}

export interface RowContextEntry extends ContextSelectionEntry {
  row: SessionContextPathEntry
}

export function contextEntry(row: SessionContextPathEntry): RowContextEntry {
  return {
    id: row.messageId,
    role: row.facts.role,
    isSummary: row.kind === 'summary',
    isForkMarker: row.facts.isForkMarker,
    generating: !row.facts.contextEligible,
    steered: row.facts.steered,
    finishReason: row.facts.finishReason,
    error: row.facts.hasError && !readErrorContentDecision(row.facts) ? 'Message failed' : undefined,
    row,
  }
}

/**
 * The causal path from the thread root to `leafId` with its facts. Stores that hold the
 * thread graph answer in one read without materializing rows; otherwise, or when the store
 * cannot vouch for the path, it is read and validated through relation pages.
 */
async function readContextPath(
  rows: SessionRowStorePort,
  request: { sessionId: string; threadId: string; leafId: string | null; excludeLeaf: boolean; revision: number }
): Promise<{ path: SessionContextPathEntry[]; beforeTarget: SessionContextBeforeTarget }> {
  const { sessionId, threadId, leafId, excludeLeaf, revision } = request
  if (leafId && rows.readContextPath) {
    const projected = await rows.readContextPath({
      sessionId,
      threadId,
      messageId: leafId,
      excludeLeaf,
      expectedRevision: revision,
    })
    if (projected?.status === 'ready') return { path: projected.entries, beforeTarget: projected.beforeTarget }
  }
  const reverse: SessionKnownMessageMetadata[] = []
  const seen = new Set<string>()
  let cursor: SessionMessageRelationsCursor | undefined
  if (leafId)
    do {
      const page = await rows.readMessageRelationsPage({
        sessionId,
        threadId,
        selector: { kind: 'ancestors', messageId: leafId },
        limit: 200,
        cursor,
        expectedRevision: revision,
      })
      if (!page || page.status !== 'ready') throw new Error('Context path facts are unavailable')
      for (const row of page.rows) {
        if (seen.has(row.messageId)) throw new Error('Context path contains a cycle')
        seen.add(row.messageId)
        reverse.push(row)
      }
      cursor = page.nextCursor ?? undefined
    } while (cursor)
  const path = reverse.reverse()
  return { path, beforeTarget: rowPathFacts(path, excludeLeaf) }
}

/**
 * The bounded read: the context window of a target on the selected path (or of the active
 * leaf), served from the store's selected-path index. Returns null whenever the whole-path read
 * must answer instead (no store support, target off the selected path, legacy steering
 * records, missing projections); that read then reports any error exactly as before.
 */
async function readRowContextWindow(
  rows: SessionRowStorePort,
  request: SessionContextRequest,
  options: { reserveCurrentInput: boolean; leafComplete: boolean; pathResources: (revision: number) => boolean }
): Promise<
  | (Awaited<ReturnType<SessionRowStorePort['readCommit']>> & {
      header: SessionHeader
      thread: ThreadRow
      window: SessionContextWindow
    })
  | null
> {
  if (!rows.readContextWindow) return null
  const commit = await rows.readCommit(request.sessionId)
  if (!commit) return null
  if (request.expectedRevision !== undefined && request.expectedRevision !== commit.revision)
    throw new SessionRowConflictError(request.sessionId, request.expectedRevision, commit.revision)
  const revision = commit.revision
  const threadId = request.threadId ?? commit.record.activeThreadId
  const state = await rows.readThreadState({ sessionId: request.sessionId, threadId, expectedRevision: revision })
  if (!state || state.status !== 'ready') return null
  const active =
    threadId === commit.record.activeThreadId
      ? state
      : await rows.readThreadState({ sessionId: request.sessionId, expectedRevision: revision })
  if (!active || active.status !== 'ready') return null
  const leafId = request.targetMessageId ?? state.thread.activeLeafMessageId
  if (!leafId) return null
  const read = await rows.readContextWindow({
    sessionId: request.sessionId,
    threadId,
    expectedRevision: revision,
    rootMessageId: state.thread.rootMessageId,
    activeLeafMessageId: state.thread.activeLeafMessageId,
    leafId,
    isTarget: Boolean(request.targetMessageId),
    includeLeaf: !request.targetMessageId || Boolean(request.includeTarget),
    leafComplete: options.leafComplete,
    compactionPoints: state.thread.compactionPoints,
    maxContextMessageCount: request.maxContextMessageCount,
    reserveCurrentInput: options.reserveCurrentInput,
    pathResources: options.pathResources(revision),
  })
  if (!read || read.status !== 'ready') return null
  const final = await rows.readCommit(request.sessionId)
  if (final?.revision !== revision)
    throw new SessionRowConflictError(request.sessionId, revision, final?.revision ?? null)
  return {
    ...commit,
    header: contextHeader(commit.record, active.thread),
    thread: state.thread,
    window: read.window,
  }
}

/**
 * A generation's frozen conversation scope without reading the path up front: the whole
 * selected path at the read revision. Loaded only when a steer is requested; if the selected
 * path's prefix no longer matches its fingerprint the original topology cannot be recovered
 * and the scope is null, which keeps the requested messages queued.
 */
function lazyConversationScope(
  rows: SessionRowStorePort,
  sessionId: string,
  thread: ThreadRow,
  scope: SessionContextWindow['scope']
): () => Promise<ReadonlySet<string> | null> {
  return async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const commit = await rows.readCommit(sessionId)
      if (!commit) return null
      try {
        const state = await rows.readThreadState({
          sessionId,
          threadId: thread.threadId,
          expectedRevision: commit.revision,
        })
        if (!state || state.status !== 'ready' || state.thread.rootMessageId !== thread.rootMessageId) return null
        const ids: string[] = []
        let cursor: SessionMessageRelationsCursor | undefined
        if (thread.rootMessageId)
          do {
            const page = await rows.readMessageRelationsPage({
              sessionId,
              threadId: thread.threadId,
              selector: { kind: 'selected-path', messageId: thread.rootMessageId },
              expectedRevision: commit.revision,
              limit: 200,
              cursor,
            })
            if (!page || page.status !== 'ready') return null
            for (const row of page.rows) if (ids.length < scope.length) ids.push(row.messageId)
            cursor = ids.length < scope.length ? (page.nextCursor ?? undefined) : undefined
          } while (cursor)
        return ids.length === scope.length && fingerprintPathIds(ids) === scope.fingerprint ? new Set(ids) : null
      } catch (error) {
        if (!(error instanceof SessionRowConflictError)) throw error
      }
    }
    return null
  }
}

export async function readRowContextPlan(rows: SessionRowStorePort, request: SessionContextRequest) {
  const commit = await rows.readCommit(request.sessionId)
  if (!commit) return null
  if (request.expectedRevision !== undefined && request.expectedRevision !== commit.revision)
    throw new SessionRowConflictError(request.sessionId, request.expectedRevision, commit.revision)
  const revision = commit.revision
  const targetSelection = request.targetMessageId
    ? await rows.readMessageMetadata({
        sessionId: request.sessionId,
        messageIds: [request.targetMessageId],
        expectedRevision: revision,
      })
    : null
  if (targetSelection && targetSelection.status !== 'ready') throw new Error('Context target facts are unavailable')
  const target = targetSelection?.status === 'ready' ? targetSelection.rows[0] : undefined
  if (request.targetMessageId && !target) throw new Error('Context target is missing')
  const threadId = request.threadId ?? target?.threadId ?? commit.record.activeThreadId
  if (target && target.threadId !== threadId) throw new Error('Context target does not belong to the requested thread')
  const state = await rows.readThreadState({ sessionId: request.sessionId, threadId, expectedRevision: revision })
  if (!state || state.status !== 'ready') throw new Error('Context thread facts are unavailable')
  const active =
    threadId === commit.record.activeThreadId
      ? state
      : await rows.readThreadState({ sessionId: request.sessionId, expectedRevision: revision })
  if (!active || active.status !== 'ready') throw new Error('Active thread facts are unavailable')
  const leafId = request.targetMessageId ? target!.messageId : state.thread.activeLeafMessageId
  const { path, beforeTarget } = await readContextPath(rows, {
    sessionId: request.sessionId,
    threadId,
    leafId,
    excludeLeaf: Boolean(request.targetMessageId),
    revision,
  })
  if (path.length && path[0].messageId !== state.thread.rootMessageId)
    throw new Error('Context path does not reach its thread root')
  const before = request.targetMessageId ? path.slice(0, -1) : path
  const candidate = request.targetMessageId && !request.includeTarget ? before : path
  const final = await rows.readCommit(request.sessionId)
  if (final?.revision !== revision)
    throw new SessionRowConflictError(request.sessionId, revision, final?.revision ?? null)
  return {
    ...commit,
    header: contextHeader(commit.record, active.thread),
    thread: state.thread,
    entries: candidate.map(contextEntry),
    target,
    beforeTarget,
  }
}

export async function readMessageBodies(
  rows: SessionRowStorePort,
  sessionId: string,
  ids: readonly string[],
  revision: number
): Promise<Map<string, Message>> {
  const messages = new Map<string, Message>()
  const batches = Array.from({ length: Math.ceil(ids.length / SESSION_TOKEN_PAGE_MESSAGES) }, (_, batch) =>
    ids.slice(batch * SESSION_TOKEN_PAGE_MESSAGES, (batch + 1) * SESSION_TOKEN_PAGE_MESSAGES)
  )
  const selections = await Promise.all(
    batches.map((messageIds) => rows.readMessages({ sessionId, messageIds, expectedRevision: revision }))
  )
  for (const selection of selections) {
    if (!selection) throw new SessionRowConflictError(sessionId, revision, null)
    for (const row of selection.messages) messages.set(row.messageId, row.message)
  }
  return messages
}

type ReadMessageBodies = (ids: readonly string[], revision: number) => Promise<Map<string, Message>>

async function readContextPayloads(
  readBodies: ReadMessageBodies,
  ids: readonly string[],
  revision: number,
  loaded: Map<string, Message>
): Promise<Map<string, Message>> {
  const missing = ids.filter((id) => !loaded.has(id))
  if (missing.length) {
    for (const [id, message] of await readBodies(missing, revision)) loaded.set(id, message)
  }
  return loaded
}

export async function resolveRowContextErrors(
  rows: SessionRowStorePort,
  plan: NonNullable<Awaited<ReturnType<typeof readRowContextPlan>>>,
  {
    entries = plan.entries,
    loaded = new Map<string, Message>(),
    readBodies = (ids, revision) => readMessageBodies(rows, plan.record.id, ids, revision),
  }: { entries?: RowContextEntry[]; loaded?: Map<string, Message>; readBodies?: ReadMessageBodies } = {}
) {
  const ordered = orderSteeredMessagesForModel(entries).filter(isContextEligibleMessage)
  const point = findLatestApplicableCompactionPoint(ordered, plan.thread.compactionPoints)
  const boundary = point ? ordered.findIndex((entry) => entry.id === point.boundaryMessageId) : -1
  const unresolved = ordered.slice(boundary + 1).filter(({ row }) => mayHaveQuotaInterruptedContent(row))
  if (!unresolved.length) return { entries, point, loaded }

  await readContextPayloads(
    readBodies,
    unresolved.map(({ id }) => id),
    plan.revision,
    loaded
  )
  return {
    point,
    loaded,
    entries: entries.map((entry) => {
      const message = loaded.get(entry.id)
      return message && hasContentFromQuotaInterruptedReply(message) ? { ...entry, error: undefined } : entry
    }),
  }
}

async function readWindowContextSource(
  rows: SessionRowStorePort,
  request: SessionContextRequest,
  bounded: NonNullable<Awaited<ReturnType<typeof readRowContextWindow>>>,
  readBodies: ReadMessageBodies
): Promise<SessionContextSource> {
  const { window } = bounded
  const targetId = request.targetMessageId
  const candidates = window.candidates.map((row) => {
    const entry = contextEntry(row)
    return request.includeTarget && entry.id === targetId ? { ...entry, generating: false } : entry
  })
  const ids = [...new Set([...candidates.map((entry) => entry.id), ...(targetId ? [targetId] : [])])]
  const messages = await readBodies(ids, bounded.revision)
  const get = (id: string) => {
    const message = messages.get(id)
    if (!message) throw new Error(`Context message ${id} is missing`)
    return message
  }
  const point = window.compactionPoint
  return {
    header: bounded.header,
    thread: bounded.thread,
    revision: bounded.revision,
    candidateMessages: candidates.map((entry) => get(entry.id)),
    compactionPoints: bounded.thread.compactionPoints,
    targetMessage: targetId ? get(targetId) : undefined,
    mode: point ? 'compacted' : 'full-path',
    beforeTarget: window.beforeTarget,
    effectiveCompactionPoint: point,
    ...(request.includeConversationIds
      ? { conversationScope: lazyConversationScope(rows, request.sessionId, bounded.thread, window.scope) }
      : {}),
  }
}

/** Generation alone materializes its causal request path; token jobs use independent pages below. */
export async function readRowContextSource(
  rows: SessionRowStorePort,
  request: SessionContextRequest,
  options: { libraryRevision?: number; readBodies?: ReadMessageBodies } = {}
): Promise<SessionContextSource | null> {
  const readBodies: ReadMessageBodies =
    options.readBodies ?? ((ids, revision) => readMessageBodies(rows, request.sessionId, ids, revision))
  if (!request.includePathMessageIds) {
    const bounded = await readRowContextWindow(rows, request, {
      reserveCurrentInput: Boolean(request.reserveCurrentInput),
      leafComplete: Boolean(request.targetMessageId && request.includeTarget),
      // A library verified at this very revision holds every resource of the path.
      pathResources: (revision) => options.libraryRevision !== revision,
    })
    if (bounded) return readWindowContextSource(rows, request, bounded, readBodies)
  }
  const plan = await readRowContextPlan(rows, request)
  if (!plan) return null
  const { entries, point, loaded } = await resolveRowContextErrors(rows, plan, {
    entries: plan.entries.map((entry) =>
      request.includeTarget && entry.id === plan.target?.messageId ? { ...entry, generating: false } : entry
    ),
    readBodies,
  })
  const draft: ContextSelectionEntry = { id: 'context-current-input', role: 'user' }
  const selection = selectContextEntries<ContextSelectionEntry>(
    request.reserveCurrentInput ? [...entries, draft] : entries,
    { compactionPoints: plan.thread.compactionPoints, maxContextMessageCount: request.maxContextMessageCount }
  ).filter((entry) => entry !== draft)
  const selectedIds = new Set(selection.map((entry) => entry.id))
  // Hosts select again after adding their current input. Retain the checkpoint's
  // boundary only when its summary remains in that window, so it stays applicable.
  if (point && selectedIds.has(point.summaryMessageId)) selectedIds.add(point.boundaryMessageId)
  const candidates = entries.filter((entry) => selectedIds.has(entry.id))
  const mode: SessionContextSource['mode'] = point ? 'compacted' : 'full-path'
  let conversationMessageIds: string[] | undefined
  if (request.includeConversationIds) {
    conversationMessageIds = plan.entries.map((entry) => entry.id)
    const seen = new Set(conversationMessageIds)
    if (plan.target && !seen.has(plan.target.messageId)) {
      conversationMessageIds.push(plan.target.messageId)
      seen.add(plan.target.messageId)
    }
    if (plan.target?.activeChildId) {
      let cursor: SessionMessageRelationsCursor | undefined
      do {
        const page = await rows.readMessageRelationsPage({
          sessionId: request.sessionId,
          threadId: plan.thread.threadId,
          selector: { kind: 'selected-path', messageId: plan.target.messageId, includeStart: false },
          expectedRevision: plan.revision,
          limit: 200,
          cursor,
        })
        if (!page || page.status !== 'ready') throw new Error('Conversation path identities are unavailable')
        for (const row of page.rows) {
          if (seen.has(row.messageId)) throw new Error('Conversation path contains a cycle')
          seen.add(row.messageId)
          conversationMessageIds.push(row.messageId)
        }
        cursor = page.nextCursor ?? undefined
      } while (cursor)
    }
  }
  const ids = [...new Set([...candidates.map((entry) => entry.id), ...(plan.target ? [plan.target.messageId] : [])])]
  const messages = await readContextPayloads(readBodies, ids, plan.revision, loaded)
  const get = (id: string) => {
    const message = messages.get(id)
    if (!message) throw new Error(`Context message ${id} is missing`)
    return message
  }
  return {
    header: plan.header,
    thread: plan.thread,
    revision: plan.revision,
    candidateMessages: candidates.map((entry) => get(entry.id)),
    pathMessageIds: plan.entries.map((entry) => entry.id),
    compactionPoints: plan.thread.compactionPoints,
    targetMessage: plan.target ? get(plan.target.messageId) : undefined,
    mode,
    beforeTarget: plan.beforeTarget,
    effectiveCompactionPoint: point,
    ...(conversationMessageIds ? { conversationMessageIds } : {}),
  }
}

export async function createRowTokenPlan(
  rows: SessionRowStorePort,
  request: SessionTokenPlanRequest
): Promise<SessionTokenPlan | null> {
  const bounded = await readRowContextWindow(rows, request, {
    reserveCurrentInput: true,
    leafComplete: false,
    pathResources: () => false,
  })
  if (bounded) {
    const { window } = bounded
    return {
      sessionId: request.sessionId,
      revision: bounded.revision,
      header: bounded.header,
      thread: bounded.thread,
      beforeTarget: window.beforeTarget,
      messageIds: window.selected.map((entry) => entry.messageId),
      projectionEntries: window.selected.map((entry) => ({
        role: entry.facts.role,
        isSummary: entry.kind === 'summary',
      })),
      canManualCompact: window.canManualCompact,
    }
  }
  const plan = await readRowContextPlan(rows, request)
  if (!plan) return null
  const { entries } = await resolveRowContextErrors(rows, plan)
  const draft: ContextSelectionEntry = { id: 'token-draft', role: 'user' }
  const options = {
    compactionPoints: plan.thread.compactionPoints,
    maxContextMessageCount: request.maxContextMessageCount,
  }
  const selected = selectContextEntries<ContextSelectionEntry>([...entries, draft], options).filter(
    (entry) => entry !== draft
  )
  const full = selectContextEntries(entries, { compactionPoints: plan.thread.compactionPoints })
  return {
    sessionId: request.sessionId,
    revision: plan.revision,
    header: plan.header,
    thread: plan.thread,
    // Token plans carry the light path facts only; resources come from the session library.
    beforeTarget: { ...plan.beforeTarget, sandboxSeedAttachments: [], fileResourceKeys: [] },
    messageIds: selected.map((entry) => entry.id),
    projectionEntries: selected.map(({ role, isSummary }) => ({ role, isSummary })),
    canManualCompact: full.some((entry) => !entry.isSummary && entry.role !== 'system'),
  }
}

export interface TokenEntryMemory {
  read(
    sessionId: string,
    revision: number,
    cacheKey: string,
    ids: readonly string[]
  ): { found: Map<string, SessionTokenCacheEntry>; missing: string[] }
  remember(sessionId: string, revision: number, cacheKey: string, entries: readonly SessionTokenCacheEntry[]): void
}

async function readTokenEntries(
  rows: SessionRowStorePort,
  plan: SessionTokenPlan,
  cacheKey: string,
  ids: readonly string[],
  memory?: TokenEntryMemory
): Promise<SessionTokenCacheEntry[]> {
  const known = memory?.read(plan.sessionId, plan.revision, cacheKey, ids)
  const missing = known ? known.missing : ids
  const stored = new Map<string, SessionTokenCacheEntry>()
  if (missing.length) {
    const cache = await rows.readTokenCache({
      sessionId: plan.sessionId,
      messageIds: missing,
      cacheKey,
      expectedRevision: plan.revision,
    })
    if (!cache) throw new SessionRowConflictError(plan.sessionId, plan.revision, null)
    if (
      cache.entries.length !== missing.length ||
      cache.entries.some((entry, index) => entry.messageId !== missing[index])
    )
      throw new Error('Token source is missing')
    memory?.remember(plan.sessionId, plan.revision, cacheKey, cache.entries)
    for (const entry of cache.entries) stored.set(entry.messageId, entry)
  }
  return ids.map((id) => {
    const entry = known?.found.get(id) ?? stored.get(id)
    if (!entry) throw new Error('Token source is missing')
    return entry
  })
}

export async function readRowTokenPage(
  rows: SessionRowStorePort,
  request: SessionTokenPageRequest,
  memory?: TokenEntryMemory
): Promise<SessionTokenPage> {
  const { plan, offset, limit } = request
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > SESSION_TOKEN_PAGE_MESSAGES
  )
    throw new Error('Invalid token page')
  const ids = plan.messageIds.slice(offset, offset + limit)
  const cached = await readTokenEntries(rows, plan, request.cacheKey, ids, memory)
  const maxBytes = request.maxBytes ?? SESSION_TOKEN_PAGE_BYTES
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > SESSION_TOKEN_PAGE_BYTES)
    throw new Error('Invalid token payload budget')
  const entries: SessionTokenCacheEntry[] = []
  let payloadBytes = 0
  for (const entry of cached) {
    if (!Number.isSafeInteger(entry.payloadBytes) || entry.payloadBytes < 0)
      throw new Error('Invalid token payload identity')
    const bytes = entry.value ? 0 : entry.payloadBytes
    if (entries.length && payloadBytes + bytes > maxBytes) break
    entries.push(entry)
    payloadBytes += bytes
    if (payloadBytes > maxBytes) break
  }
  const missingIds = entries.filter((entry) => !entry.value).map((entry) => entry.messageId)
  const selected = missingIds.length
    ? await rows.readMessages({ sessionId: plan.sessionId, messageIds: missingIds, expectedRevision: plan.revision })
    : null
  if (missingIds.length && (!selected || selected.messages.length !== missingIds.length))
    throw new Error('Token payload is missing')
  return {
    sessionId: plan.sessionId,
    revision: plan.revision,
    entries,
    messages: selected?.messages.map((row) => row.message) ?? [],
    textTokens: selected?.textTokens,
    nextOffset: offset + entries.length < plan.messageIds.length ? offset + entries.length : null,
  }
}
