import type { MessageRow } from '@chatbox/core/session/session-tree'
import { useRef, useSyncExternalStore } from 'react'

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

export function useForkSwitchTargets(progress: ForkSwitchProgress, sessionId: string): ReadonlyMap<string, number> {
  return useSyncExternalStore(
    progress.subscribe,
    () => progress.targetPositions(sessionId),
    () => progress.targetPositions(sessionId)
  )
}

export interface ForkSwitchView {
  targets: ReadonlyMap<string, number>
  switchingPivotIds: ReadonlySet<string>
}

export function useForkSwitchView(
  progress: ForkSwitchProgress,
  sessionId: string,
  rows: readonly Pick<MessageRow, 'messageId' | 'fork'>[],
  branchReading: boolean
): ForkSwitchView {
  const targets = useForkSwitchTargets(progress, sessionId)
  const recent = useRef<ReadonlySet<string>>(NO_PIVOTS)
  if (targets.size) recent.current = new Set(targets.keys())
  else if (!branchReading) recent.current = NO_PIVOTS
  const candidates = targets.size ? targets : recent.current
  if (!candidates.size) return { targets, switchingPivotIds: NO_PIVOTS }
  const shown = new Map(rows.flatMap((row) => (row.fork ? [[row.messageId, row.fork.position] as const] : [])))
  const switchingPivotIds = new Set(
    [...candidates.keys()].filter(
      (pivotId) => branchReading || (targets.has(pivotId) && targets.get(pivotId) !== shown.get(pivotId))
    )
  )
  return { targets, switchingPivotIds: switchingPivotIds.size ? switchingPivotIds : NO_PIVOTS }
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
