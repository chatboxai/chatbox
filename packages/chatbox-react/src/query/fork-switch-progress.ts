import type { MessageRow } from '@chatbox/core/session/session-tree'
import { useLayoutEffect, useMemo, useSyncExternalStore } from 'react'

export type ForkSwitchTarget = 'next' | 'prev' | { position: number }

export interface ForkSwitchSource {
  position: number
  count: number
}

interface PendingForkSwitch {
  position: number
  pending: number
}

const NO_TARGETS: ReadonlyMap<string, number> = new Map()
const NO_PIVOTS: ReadonlySet<string> = new Set()

export class ForkSwitchProgress {
  private readonly sessions = new Map<string, ReadonlyMap<string, PendingForkSwitch>>()
  private readonly targets = new Map<string, ReadonlyMap<string, number>>()
  private readonly listeners = new Set<() => void>()

  async run(
    sessionId: string,
    pivotId: string,
    fork: ForkSwitchSource,
    target: ForkSwitchTarget,
    perform: () => Promise<void>
  ): Promise<void> {
    const current = this.sessions.get(sessionId)?.get(pivotId)
    const from = current?.position ?? fork.position
    const position =
      typeof target === 'object'
        ? target.position
        : (from + (target === 'next' ? 1 : fork.count - 1)) % Math.max(fork.count, 1)
    this.update(sessionId, pivotId, { position, pending: (current?.pending ?? 0) + 1 })
    try {
      await perform()
    } finally {
      const settled = this.sessions.get(sessionId)?.get(pivotId)
      this.update(
        sessionId,
        pivotId,
        settled && settled.pending > 1 ? { ...settled, pending: settled.pending - 1 } : null
      )
    }
  }

  targetPositions = (sessionId: string): ReadonlyMap<string, number> => {
    const cached = this.targets.get(sessionId)
    if (cached) return cached
    const pending = this.sessions.get(sessionId)
    if (!pending) return NO_TARGETS
    const targets = new Map([...pending].map(([pivotId, entry]) => [pivotId, entry.position]))
    this.targets.set(sessionId, targets)
    return targets
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private update(sessionId: string, pivotId: string, entry: PendingForkSwitch | null): void {
    const next = new Map(this.sessions.get(sessionId))
    if (entry) next.set(pivotId, entry)
    else next.delete(pivotId)
    if (next.size) this.sessions.set(sessionId, next)
    else this.sessions.delete(sessionId)
    this.targets.delete(sessionId)
    for (const listener of this.listeners) listener()
  }
}

export function useForkSwitchTarget(
  progress: ForkSwitchProgress,
  sessionId: string,
  pivotId: string
): number | undefined {
  return useSyncExternalStore(
    progress.subscribe,
    () => progress.targetPositions(sessionId).get(pivotId),
    () => progress.targetPositions(sessionId).get(pivotId)
  )
}

type BranchSwitchRow = Pick<MessageRow, 'messageId' | 'fork'>

const NO_MESSAGES: ReadonlySet<string> = new Set()

export class BranchSwitchRows {
  private rows: readonly BranchSwitchRow[] = []
  private reading = false
  private recent: ReadonlySet<string> = NO_PIVOTS
  private switching: ReadonlySet<string> = NO_MESSAGES
  private readonly listeners = new Set<() => void>()
  private release: (() => void) | null = null

  constructor(
    private readonly progress: ForkSwitchProgress,
    private readonly sessionId: string
  ) {}

  update(rows: readonly BranchSwitchRow[], branchReading: boolean): void {
    this.rows = rows
    this.reading = branchReading
    this.recompute()
  }

  isSwitching = (messageId: string): boolean => this.switching.has(messageId)

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    this.release ??= this.progress.subscribe(() => this.recompute())
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size || !this.release) return
      this.release()
      this.release = null
    }
  }

  private recompute(): void {
    const targets = this.progress.targetPositions(this.sessionId)
    if (targets.size) this.recent = new Set(targets.keys())
    else if (!this.reading) this.recent = NO_PIVOTS
    const candidates = targets.size ? [...targets.keys()] : [...this.recent]
    const shown = new Map(this.rows.flatMap((row) => (row.fork ? [[row.messageId, row.fork.position] as const] : [])))
    const pivots = new Set(
      candidates.filter(
        (pivotId) => this.reading || (targets.has(pivotId) && targets.get(pivotId) !== shown.get(pivotId))
      )
    )
    const first = firstSwitchingRowIndex(this.rows, pivots)
    const next = first === null ? NO_MESSAGES : new Set(this.rows.slice(first).map((row) => row.messageId))
    if (next.size === this.switching.size && [...next].every((id) => this.switching.has(id))) return
    this.switching = next
    for (const listener of this.listeners) listener()
  }
}

export function useBranchSwitchRows(
  progress: ForkSwitchProgress,
  sessionId: string,
  rows: readonly BranchSwitchRow[],
  branchReading: boolean
): BranchSwitchRows {
  const store = useMemo(() => new BranchSwitchRows(progress, sessionId), [progress, sessionId])
  useLayoutEffect(() => store.update(rows, branchReading), [store, rows, branchReading])
  return store
}

export function useIsBranchSwitching(store: BranchSwitchRows, messageId: string): boolean {
  return useSyncExternalStore(
    store.subscribe,
    () => store.isSwitching(messageId),
    () => store.isSwitching(messageId)
  )
}

export function firstSwitchingRowIndex(
  rows: readonly Pick<MessageRow, 'messageId' | 'fork'>[],
  switchingPivotIds: ReadonlySet<string>
): number | null {
  if (!switchingPivotIds.size) return null
  const indexes = new Map(rows.map((row, index) => [row.messageId, index]))
  let first: number | null = null
  for (const pivotId of switchingPivotIds) {
    const pivotIndex = indexes.get(pivotId)
    if (pivotIndex === undefined) continue
    const branchPointId = rows[pivotIndex].fork?.branchPointId
    const start = (branchPointId !== undefined ? indexes.get(branchPointId) : undefined) ?? pivotIndex
    if (first === null || start + 1 < first) first = start + 1
  }
  return first
}
