import type { SessionContextBeforeTarget } from '../ports/session-context-source'
import type { CompactionPoint } from '../types/session'
import { SeedAttachmentCollector } from './context-path-facts'
import {
  type ContextPathIndex,
  type ContextPathIndexRow,
  type ContextPathStats,
  isContextEligibleRow,
  isQualifyingRow,
  mayHaveQuotaInterruptedContent,
} from './context-path-index'

export interface ContextWindowRequest {
  /** The target, or the thread's active leaf when there is no target. */
  leafId: string
  /** A generation target: the path facts leave it out. */
  isTarget: boolean
  /** Whether the candidate entries include the leaf (no target, or `includeTarget`). */
  includeLeaf: boolean
  /** Treat the leaf as complete, as a resumed continuation does. */
  leafComplete: boolean
  compactionPoints: readonly CompactionPoint[]
  maxContextMessageCount?: number
  reserveCurrentInput?: boolean
  /** Union the path's seeds and resource keys; only needed without a verified session library. */
  pathResources: boolean
}

export interface ContextWindowSelection {
  /** Selected path depths in selection order; the reserved current input is left out. */
  selected: number[]
  /** Candidate depths in path order: the selection plus the applied point's boundary when its summary is kept. */
  candidates: number[]
  point?: CompactionPoint
  /** Whether the uncapped selection holds a conversation message (manual compaction is possible). */
  canManualCompact: boolean
  beforeTarget: SessionContextBeforeTarget
  /** Path rows the selection visited; the common path stays far below the path length. */
  rowsRead: number
}

export type ContextWindowOutcome =
  | { status: 'ready'; selection: ContextWindowSelection }
  | {
      status: 'unavailable'
      reason: 'target-off-path' | 'leaf-mismatch' | 'legacy-steering' | 'empty-path' | 'error-content-needs-payloads'
    }

/**
 * The context selector (`selectContextEntries` plus `readRowContextSource`'s boundary
 * retention) evaluated on a selected-path index instead of the whole path. It reads the
 * compaction points' endpoints by id, the prefix statistics at a few depths, and walks back
 * from the leaf only over the rows the window keeps. It stops at the applied point's
 * boundary, or earlier when the cap's sticky window is already filled.
 */
export function selectContextWindow(index: ContextPathIndex, request: ContextWindowRequest): ContextWindowOutcome {
  if (!index.length) return { status: 'unavailable', reason: 'empty-path' }
  const leaf = index.depthOf(request.leafId)
  if (leaf === undefined) return { status: 'unavailable', reason: 'target-off-path' }
  if (!request.isTarget && leaf !== index.length - 1) return { status: 'unavailable', reason: 'leaf-mismatch' }
  const end = request.includeLeaf ? leaf : leaf - 1
  let rowsRead = 0
  const row = (depth: number): ContextPathIndexRow => {
    rowsRead++
    return index.rowAt(depth)
  }
  const override = request.includeLeaf && request.leafComplete
  const eligible = (depth: number, value = row(depth)) =>
    override && depth === leaf ? !value.facts.isForkMarker : isContextEligibleRow(value)
  const qualifying = (depth: number) => {
    const value = row(depth)
    return isQualifyingRow(value, eligible(depth, value))
  }
  // Prefix statistics through `depth` as the candidate entries see them (the completed leaf included).
  const stats = (depth: number): ContextPathStats => {
    const stored = index.statsAt(depth)
    if (!override || depth < leaf) return stored
    const value = row(leaf)
    const before = isContextEligibleRow(value)
    const after = !value.facts.isForkMarker
    if (before === after) return stored
    const previous = index.statsAt(leaf - 1)
    const qualifies = isQualifyingRow(value, after)
    return {
      ...stored,
      qualifying: previous.qualifying + Number(qualifies),
      qualifyingNonSystem: previous.qualifyingNonSystem + Number(qualifies && value.facts.role !== 'system'),
      errorContentCandidates: previous.errorContentCandidates + Number(after && mayHaveQuotaInterruptedContent(value)),
      firstEligibleSystem:
        previous.firstEligibleSystem >= 0 || !(after && value.facts.role === 'system')
          ? previous.firstEligibleSystem
          : leaf,
      firstQualifying: previous.firstQualifying >= 0 || !qualifies ? previous.firstQualifying : leaf,
    }
  }
  const firstQualifyingAfter = (after: number): number => {
    if (end <= after) return -1
    if (override && end === leaf) {
      const found = leaf - 1 > after ? index.firstQualifyingAfter(after, leaf - 1) : -1
      return found >= 0 ? found : qualifying(leaf) ? leaf : -1
    }
    return index.firstQualifyingAfter(after, end)
  }

  const endStats = stats(end)
  if (endStats.legacySteeredMove > 0) return { status: 'unavailable', reason: 'legacy-steering' }

  // findLatestApplicableCompactionPoint: both endpoints among the eligible candidates, latest createdAt.
  let point: CompactionPoint | undefined
  let boundary = -1
  let summary = -1
  for (const candidate of request.compactionPoints) {
    const b = index.depthOf(candidate.boundaryMessageId)
    const s = index.depthOf(candidate.summaryMessageId)
    if (b === undefined || s === undefined || b > end || s > end || !eligible(b) || !eligible(s)) continue
    if (!point || candidate.createdAt > point.createdAt) {
      point = candidate
      boundary = b
      summary = s
    }
  }

  // The selector's list: [system?, summary] + qualifying rows after the boundary (or all of them) + input.
  const prefix: number[] = []
  if (point) {
    const system = endStats.firstEligibleSystem
    if (system >= 0 && !(system === summary || (system > boundary && row(system).kind !== 'summary')))
      prefix.push(system)
    prefix.push(summary)
  }
  const listed = prefix.filter((depth) => !row(depth).facts.hasError)
  const after = point ? boundary : -1
  const prefixStats = stats(after)
  if (endStats.errorContentCandidates > prefixStats.errorContentCandidates)
    return { status: 'unavailable', reason: 'error-content-needs-payloads' }
  const qualifyingCount = endStats.qualifying - prefixStats.qualifying
  const draft = Boolean(request.reserveCurrentInput)
  const total = listed.length + qualifyingCount + Number(draft)

  // The head: the first element, kept outside the sticky window when it is a system message.
  let head: number | 'draft' | null = null
  if (listed.length) head = listed[0]
  else if (qualifyingCount) head = firstQualifyingAfter(after)
  else if (draft) head = 'draft'
  const limit = request.maxContextMessageCount
  const capped = limit !== undefined && limit < Number.MAX_SAFE_INTEGER
  const systemHead = capped && typeof head === 'number' && row(head).facts.role === 'system'
  const working = total - Number(systemHead)
  let keep = working
  if (capped) {
    const effectiveLimit = limit + 1
    const overflow = working - effectiveLimit
    if (overflow > 0) {
      const chunk = Math.max(1, Math.ceil(effectiveLimit / 4))
      keep = Math.max(0, working - Math.ceil(overflow / chunk) * chunk)
    }
  }

  // Walk back from the end over the kept part of the working list.
  const tail: number[] = []
  let need = keep
  if (draft && need > 0) need--
  const listedWorking = systemHead && listed.length ? listed.slice(1) : listed
  const lowest = systemHead && !listed.length ? (head as number) : after
  for (let depth = end; depth > lowest && need > 0; depth--) {
    if (!qualifying(depth)) continue
    tail.push(depth)
    need--
  }
  for (let index = listedWorking.length - 1; index >= 0 && need > 0; index--, need--) tail.push(listedWorking[index])
  const selected = [...(systemHead ? [head as number] : []), ...tail.reverse()]

  const kept = new Set(selected)
  if (point && kept.has(summary)) kept.add(boundary)
  const candidates = [...kept].sort((left, right) => left - right)

  const canManualCompact =
    listed.some((depth) => row(depth).kind !== 'summary' && row(depth).facts.role !== 'system') ||
    endStats.qualifyingNonSystem - prefixStats.qualifyingNonSystem > 0

  // rowPathFacts over the path through the leaf, leaving a target out.
  const factsEnd = request.isTarget ? leaf - 1 : leaf
  const facts = index.statsAt(factsEnd)
  const beforeTarget: SessionContextBeforeTarget = {
    firstMessageTimestamp: row(0).facts.timestamp,
    userMessageCount: facts.user,
    hasAssistantMessage: facts.assistant > 0,
    hasLegacyCommandHistory: facts.legacyCommand > 0,
    sandboxSeedAttachments: [],
    fileResourceKeys: [],
  }
  if (facts.lastUser >= 0) beforeTarget.lastUserMessageId = row(facts.lastUser).messageId
  if (request.pathResources) {
    const seeds = new SeedAttachmentCollector(beforeTarget.sandboxSeedAttachments)
    for (let depth = 0; depth <= factsEnd; depth++) {
      const value = row(depth)
      if (value.facts.seedAttachments) seeds.add(value.facts.seedAttachments.map((seed) => ({ ...seed })))
      if (value.facts.fileResourceKeys) beforeTarget.fileResourceKeys.push(...value.facts.fileResourceKeys)
    }
  }
  return {
    status: 'ready',
    selection: { selected, candidates, point, canManualCompact, beforeTarget, rowsRead },
  }
}
