import { type ContextSelectionEntry, selectContextEntries } from '@shared/context/builder'
import { findLatestApplicableCompactionPoint } from '@shared/context/compaction-points'
import { isContextEligibleMessage } from '@shared/context/message-eligibility'
import { orderSteeredMessagesForModel } from '@shared/utils/message'
import type { CompactionPoint, Message } from '../types/session'
import { rowPathFacts } from './context-path-facts'
import { readErrorContentDecision, type ContextPathIndexRow } from './context-path-index'
import { deriveMessageFacts } from './message-facts'
import type { ThreadLink } from './thread-links'

/** A deterministic PRNG so randomized cases are reproducible from their seed. */
export function random(seed: number) {
  let state = seed >>> 0 || 1
  const next = () => {
    state ^= state << 13
    state >>>= 0
    state ^= state >>> 17
    state ^= state << 5
    state >>>= 0
    return state / 0x100000000
  }
  return {
    next,
    int: (max: number) => Math.floor(next() * max),
    pick: <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)],
    chance: (p: number) => next() < p,
  }
}

export type TestMessage = Message & { generating?: boolean }

export function link(
  message: TestMessage,
  parentMessageId: string | null,
  activeChildId: string | null,
  siblingOrder = 0
): ThreadLink {
  return {
    sessionId: 's',
    threadId: 's',
    messageId: message.id,
    parentMessageId,
    activeChildId,
    siblingOrder,
    kind: message.isSummary ? 'summary' : 'message',
    status: message.generating ? 'generating' : 'settled',
    createdAt: 1,
    updatedAt: 1,
    branchId: null,
    facts: deriveMessageFacts(message),
  }
}

/** A random message with every fact the selector reads varied. */
export function randomMessage(rng: ReturnType<typeof random>, id: string): TestMessage {
  const role = rng.pick(['user', 'user', 'assistant', 'assistant', 'system'] as const)
  const message: TestMessage = {
    id,
    role,
    contentParts: [{ type: 'text', text: `${id} ${'x'.repeat(rng.int(40))}` }],
    timestamp: rng.int(1000),
  }
  if (rng.chance(0.08)) message.generating = true
  if (rng.chance(0.06)) message.error = 'failed'
  if (rng.chance(0.04)) message.isForkMarker = true
  if (rng.chance(0.06)) message.isSummary = true
  if (role === 'user' && rng.chance(0.08)) message.steered = true
  if (role === 'assistant' && rng.chance(0.2)) message.finishReason = rng.pick(['steered', 'stop'] as const)
  if (rng.chance(0.1))
    message.files = [{ id: `f-${id}`, name: `${id}.txt`, fileType: 'text/plain', storageKey: `file:${id}` }]
  return message
}

export interface OracleRequest {
  isTarget: boolean
  includeLeaf: boolean
  leafComplete: boolean
  compactionPoints: readonly CompactionPoint[]
  maxContextMessageCount?: number
  reserveCurrentInput?: boolean
}

function entryOf(row: ContextPathIndexRow): ContextSelectionEntry {
  return {
    id: row.messageId,
    role: row.facts.role,
    isSummary: row.kind === 'summary',
    isForkMarker: row.facts.isForkMarker,
    generating: !row.facts.contextEligible,
    steered: row.facts.steered,
    finishReason: row.facts.finishReason,
    error: row.facts.hasError && !readErrorContentDecision(row.facts) ? 'Message failed' : undefined,
  }
}

/**
 * The whole-path computation as `readRowContextSource` and `createRowTokenPlan` perform it
 * today, over the complete path root → target.
 */
export function oracleContext(path: readonly ContextPathIndexRow[], request: OracleRequest) {
  const all = path.map(entryOf)
  const leafId = all.at(-1)?.id
  let entries = request.isTarget && !request.includeLeaf ? all.slice(0, -1) : all
  if (request.leafComplete)
    entries = entries.map((entry) => (entry.id === leafId ? { ...entry, generating: false } : entry))
  const point = findLatestApplicableCompactionPoint(
    orderSteeredMessagesForModel(entries).filter(isContextEligibleMessage),
    [...request.compactionPoints]
  )
  const draft: ContextSelectionEntry = { id: 'draft', role: 'user' }
  const selection = selectContextEntries(request.reserveCurrentInput ? [...entries, draft] : entries, {
    compactionPoints: [...request.compactionPoints],
    maxContextMessageCount: request.maxContextMessageCount,
  }).filter((entry) => entry !== draft)
  const selectedIds = new Set(selection.map((entry) => entry.id))
  if (point && selectedIds.has(point.summaryMessageId)) selectedIds.add(point.boundaryMessageId)
  const candidates = entries.filter((entry) => selectedIds.has(entry.id)).map((entry) => entry.id)
  const full = selectContextEntries(entries, { compactionPoints: [...request.compactionPoints] })
  const facts = rowPathFacts(path as ReadonlyArray<ContextPathIndexRow & { messageId: string }>, request.isTarget)
  const reordered = orderSteeredMessagesForModel(entries).some((entry, index) => entry !== entries[index])
  return {
    point,
    selected: selection.map((entry) => entry.id),
    candidates,
    canManualCompact: full.some((entry) => !entry.isSummary && entry.role !== 'system'),
    beforeTarget: facts,
    reordered,
  }
}
