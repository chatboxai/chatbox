import { QUOTA_INTERRUPTED_CONTENT_VERSION } from '@shared/context/message-eligibility'
import type { MessageRowMetadata, SessionMessageFacts } from './session-tree/types'

/** The row fields the selected-path index reads; graph rows satisfy it as they are. */
export type ContextPathIndexRow = Pick<
  MessageRowMetadata,
  'messageId' | 'parentMessageId' | 'activeChildId' | 'kind' | 'status'
> & { facts: SessionMessageFacts }

/**
 * Inclusive prefix statistics of a selected path, root first. Depths are path positions;
 * `-1` means "none up to here".
 */
export interface ContextPathStats {
  /** Rows the context selector keeps without a compaction point: eligible, not a summary, not failed. */
  qualifying: number
  qualifyingNonSystem: number
  errorContentCandidates: number
  user: number
  assistant: number
  legacyCommand: number
  /** Steered users that `orderSteeredMessagesForModel` would move (legacy records). */
  legacySteeredMove: number
  lastUser: number
  lastNonSummary: number
  firstEligibleSystem: number
  firstQualifying: number
  hashA: number
  hashB: number
}

const EMPTY: ContextPathStats = Object.freeze({
  qualifying: 0,
  qualifyingNonSystem: 0,
  errorContentCandidates: 0,
  user: 0,
  assistant: 0,
  legacyCommand: 0,
  legacySteeredMove: 0,
  lastUser: -1,
  lastNonSummary: -1,
  firstEligibleSystem: -1,
  firstQualifying: -1,
  hashA: 0x811c9dc5,
  hashB: 0x01000193,
})

/** Rows kept in a snapshot's private tail before they are folded into the shared base. */
const TAIL_LIMIT = 64
/** Rows that stay in the tail after a fold, so updates of the newest rows never touch the base. */
const TAIL_KEEP = 16

/** Build counters, exposed for read-count tests and benchmarks. */
export const contextPathIndexStats = { builds: 0, builtRows: 0 }

export function isContextEligibleRow(row: ContextPathIndexRow): boolean {
  return row.facts.contextEligible && !row.facts.isForkMarker
}

export function isQualifyingRow(row: ContextPathIndexRow, eligible = isContextEligibleRow(row)): boolean {
  return eligible && row.kind !== 'summary' && (!row.facts.hasError || readErrorContentDecision(row.facts) === true)
}

type ErrorContentFacts = Pick<SessionMessageFacts, 'retainsContentAfterError' | 'errorContentVersion'>

export function readErrorContentDecision(facts: ErrorContentFacts): boolean | undefined {
  return facts.errorContentVersion === QUOTA_INTERRUPTED_CONTENT_VERSION ? facts.retainsContentAfterError : undefined
}

export function mayHaveQuotaInterruptedContent(row: {
  kind: MessageRowMetadata['kind']
  facts: Pick<SessionMessageFacts, 'role' | 'hasError' | 'hasToolCall' | 'promptCacheChars'> & ErrorContentFacts
}): boolean {
  const { facts } = row
  return (
    row.kind === 'message' &&
    facts.role === 'assistant' &&
    Boolean(facts.hasError) &&
    readErrorContentDecision(facts) === undefined &&
    (facts.hasToolCall || facts.promptCacheChars > 0)
  )
}

function hashId(hash: number, id: string, prime: number): number {
  let value = hash
  for (let index = 0; index < id.length; index++) {
    value ^= id.charCodeAt(index)
    value = Math.imul(value, prime) >>> 0
  }
  value ^= 0x1f
  return Math.imul(value, prime) >>> 0
}

function nextStats(
  previous: ContextPathStats,
  row: ContextPathIndexRow,
  depth: number,
  rowAt: (depth: number) => ContextPathIndexRow
): ContextPathStats {
  const { facts } = row
  const eligible = isContextEligibleRow(row)
  const qualifying = isQualifyingRow(row, eligible)
  // Mirrors orderSteeredMessagesForModel on the path order: the nearest non-summary row before
  // a steered user decides whether a legacy record would be moved before it.
  let move = false
  if (facts.role === 'user' && facts.steered && previous.lastNonSummary >= 0) {
    const before = rowAt(previous.lastNonSummary)
    move = before.facts.role === 'assistant' && before.facts.finishReason !== 'steered'
  }
  return {
    qualifying: previous.qualifying + Number(qualifying),
    qualifyingNonSystem: previous.qualifyingNonSystem + Number(qualifying && facts.role !== 'system'),
    errorContentCandidates: previous.errorContentCandidates + Number(eligible && mayHaveQuotaInterruptedContent(row)),
    user: previous.user + Number(facts.role === 'user'),
    assistant: previous.assistant + Number(facts.role === 'assistant'),
    legacyCommand: previous.legacyCommand + Number(facts.hasLegacyCommand),
    legacySteeredMove: previous.legacySteeredMove + Number(move),
    lastUser: facts.role === 'user' ? depth : previous.lastUser,
    lastNonSummary: row.kind !== 'summary' ? depth : previous.lastNonSummary,
    firstEligibleSystem:
      previous.firstEligibleSystem >= 0 || !(eligible && facts.role === 'system')
        ? previous.firstEligibleSystem
        : depth,
    firstQualifying: previous.firstQualifying >= 0 || !qualifying ? previous.firstQualifying : depth,
    hashA: hashId(previous.hashA, row.messageId, 0x01000193),
    hashB: hashId(previous.hashB, row.messageId, 0x5bd1e995),
  }
}

/** Fingerprint of a selected path prefix of `stats` rows; equal paths give equal fingerprints. */
export function contextPathFingerprint(length: number, stats: Pick<ContextPathStats, 'hashA' | 'hashB'>): string {
  return `${length}:${stats.hashA.toString(36)}:${stats.hashB.toString(36)}`
}

/** Fingerprint of an id sequence, computed the same way the index computes it. */
export function fingerprintPathIds(ids: readonly string[]): string {
  let hashA = EMPTY.hashA
  let hashB = EMPTY.hashB
  for (const id of ids) {
    hashA = hashId(hashA, id, 0x01000193)
    hashB = hashId(hashB, id, 0x5bd1e995)
  }
  return contextPathFingerprint(ids.length, { hashA, hashB })
}

/** Append-only storage shared by snapshots; entries below any snapshot's base length never change. */
class PathBase {
  readonly rows: ContextPathIndexRow[] = []
  readonly stats: ContextPathStats[] = []
  readonly depths = new Map<string, number>()
}

function sameIndexedRow(left: ContextPathIndexRow, right: ContextPathIndexRow): boolean {
  if (
    left.messageId !== right.messageId ||
    left.parentMessageId !== right.parentMessageId ||
    left.activeChildId !== right.activeChildId ||
    left.kind !== right.kind ||
    left.status !== right.status
  )
    return false
  const a = left.facts
  const b = right.facts
  return (
    a.role === b.role &&
    a.contextEligible === b.contextEligible &&
    Boolean(a.isForkMarker) === Boolean(b.isForkMarker) &&
    a.steered === b.steered &&
    a.finishReason === b.finishReason &&
    Boolean(a.hasError) === Boolean(b.hasError) &&
    readErrorContentDecision(a) === readErrorContentDecision(b) &&
    a.hasToolCall === b.hasToolCall &&
    a.promptCacheChars === b.promptCacheChars &&
    a.hasLegacyCommand === b.hasLegacyCommand &&
    a.timestamp === b.timestamp &&
    JSON.stringify(a.seedAttachments ?? null) === JSON.stringify(b.seedAttachments ?? null) &&
    JSON.stringify(a.fileResourceKeys ?? null) === JSON.stringify(b.fileResourceKeys ?? null)
  )
}

/**
 * An immutable snapshot of one thread's selected path (root to active leaf) with prefix
 * statistics, derived from the store's resident graph at one revision. It is never
 * persisted: a graph that is not advanced by a committed local write is reloaded, and the
 * index is rebuilt from it once. Appends below the leaf and fact changes near the leaf
 * advance it in O(changed rows); any other change of the selected path drops it.
 */
export class ContextPathIndex {
  private tailStats?: ContextPathStats[]

  private constructor(
    readonly rootMessageId: string | null,
    private readonly base: PathBase,
    private readonly baseLength: number,
    private readonly tail: readonly ContextPathIndexRow[]
  ) {}

  /** Walks the selected path once. Returns null when the path is broken. */
  static build(
    rootMessageId: string | null,
    lookup: (id: string) => ContextPathIndexRow | null | undefined
  ): ContextPathIndex | null {
    contextPathIndexStats.builds++
    const base = new PathBase()
    let previous = EMPTY
    let parent: string | null = null
    for (let id = rootMessageId; id !== null; ) {
      const row = lookup(id)
      if (!row || row.messageId !== id || row.parentMessageId !== parent || base.depths.has(id) || !row.facts)
        return null
      const depth = base.rows.length
      base.rows.push(row)
      base.depths.set(id, depth)
      previous = nextStats(previous, row, depth, (at) => base.rows[at])
      base.stats.push(previous)
      contextPathIndexStats.builtRows++
      parent = id
      id = row.activeChildId
    }
    return new ContextPathIndex(rootMessageId, base, base.rows.length, [])
  }

  get length(): number {
    return this.baseLength + this.tail.length
  }

  rowAt(depth: number): ContextPathIndexRow {
    if (depth < 0 || depth >= this.length) throw new Error('Context path depth is out of range')
    return depth < this.baseLength ? this.base.rows[depth] : this.tail[depth - this.baseLength]
  }

  depthOf(messageId: string): number | undefined {
    for (let index = 0; index < this.tail.length; index++)
      if (this.tail[index].messageId === messageId) return this.baseLength + index
    const depth = this.base.depths.get(messageId)
    return depth !== undefined && depth < this.baseLength && this.base.rows[depth].messageId === messageId
      ? depth
      : undefined
  }

  /** Inclusive prefix statistics through `depth`; `-1` gives the empty prefix. */
  statsAt(depth: number): ContextPathStats {
    if (depth < 0) return EMPTY
    if (depth >= this.length) throw new Error('Context path depth is out of range')
    if (depth < this.baseLength) return this.base.stats[depth]
    if (!this.tailStats) {
      const stats: ContextPathStats[] = []
      let previous = this.baseLength ? this.base.stats[this.baseLength - 1] : EMPTY
      for (let index = 0; index < this.tail.length; index++) {
        previous = nextStats(previous, this.tail[index], this.baseLength + index, (at) => this.rowAt(at))
        stats.push(previous)
      }
      this.tailStats = stats
    }
    return this.tailStats[depth - this.baseLength]
  }

  /** The first depth in `(after, end]` whose qualifying count exceeds the count at `after`. */
  firstQualifyingAfter(after: number, end: number): number {
    const target = this.statsAt(after).qualifying
    if (end <= after || this.statsAt(end).qualifying <= target) return -1
    let low = after + 1
    let high = end
    while (low < high) {
      const middle = (low + high) >>> 1
      if (this.statsAt(middle).qualifying > target) high = middle
      else low = middle + 1
    }
    return low
  }

  fingerprint(length = this.length): string {
    return contextPathFingerprint(length, this.statsAt(length - 1))
  }

  /**
   * The index after a committed change, or null when the selected path changed in a way it
   * does not follow (the next read rebuilds it). `lookup` answers from the new graph.
   */
  advance(
    upsert: Iterable<ContextPathIndexRow>,
    deleted: Iterable<string>,
    lookup: (id: string) => ContextPathIndexRow | null | undefined
  ): ContextPathIndex | null {
    for (const id of deleted) if (this.depthOf(id) !== undefined) return null
    let tail: ContextPathIndexRow[] | null = null
    let leaf = this.length ? this.rowAt(this.length - 1) : null
    for (const row of upsert) {
      const depth = this.depthOf(row.messageId)
      if (depth === undefined) continue
      const old = this.rowAt(depth)
      if (old === row) continue
      if (row.parentMessageId !== old.parentMessageId || !row.facts) return null
      if (row.activeChildId !== old.activeChildId && !(depth === this.length - 1 && old.activeChildId === null))
        return null
      if (depth < this.baseLength) {
        // Base rows are shared with older snapshots; only changes the index does not read may pass.
        if (!sameIndexedRow(old, { ...row, activeChildId: old.activeChildId })) return null
        if (depth === this.length - 1) leaf = row
        continue
      }
      tail ??= [...this.tail]
      tail[depth - this.baseLength] = row
      if (depth === this.length - 1) leaf = row
    }
    if (leaf && leaf.activeChildId !== null) {
      tail ??= [...this.tail]
      const seen = new Set<string>()
      let parent = leaf.messageId
      for (let id: string | null = leaf.activeChildId; id !== null; ) {
        const row = lookup(id)
        if (!row || row.messageId !== id || row.parentMessageId !== parent || !row.facts) return null
        if (seen.has(id) || this.depthOf(id) !== undefined) return null
        seen.add(id)
        tail.push(row)
        parent = id
        id = row.activeChildId
      }
    } else if (!leaf && this.rootMessageId !== null) return null
    if (!tail) return this
    return ContextPathIndex.fold(this.rootMessageId, this.base, this.baseLength, tail)
  }

  private static fold(
    rootMessageId: string | null,
    base: PathBase,
    baseLength: number,
    tail: ContextPathIndexRow[]
  ): ContextPathIndex {
    if (tail.length <= TAIL_LIMIT) return new ContextPathIndex(rootMessageId, base, baseLength, tail)
    let target = base
    if (base.rows.length !== baseLength) {
      // Another snapshot already extended this base; continue on a private copy.
      target = new PathBase()
      target.rows.push(...base.rows.slice(0, baseLength))
      target.stats.push(...base.stats.slice(0, baseLength))
      for (let depth = 0; depth < baseLength; depth++) target.depths.set(target.rows[depth].messageId, depth)
    }
    let previous = baseLength ? target.stats[baseLength - 1] : EMPTY
    const folded = tail.length - TAIL_KEEP
    for (const row of tail.slice(0, folded)) {
      const depth = target.rows.length
      target.rows.push(row)
      target.depths.set(row.messageId, depth)
      previous = nextStats(previous, row, depth, (at) => target.rows[at])
      target.stats.push(previous)
    }
    return new ContextPathIndex(rootMessageId, target, target.rows.length, tail.slice(folded))
  }
}
