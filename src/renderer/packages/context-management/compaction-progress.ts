import { CompactionProgress } from '@chatbox/core/application/context'
import { useSyncExternalStore } from 'react'

/** The renderer's single record of which sessions are compacting. */
export const compactionProgress = new CompactionProgress()

const subscribe = (listener: () => void) => compactionProgress.subscribe(listener)

export function isCompactionInProgress(sessionId: string): boolean {
  return compactionProgress.has(sessionId)
}

/** Whether `sessionId` is compacting, updated as compaction starts and finishes. */
export function useIsCompactionInProgress(sessionId: string | undefined): boolean {
  return useSyncExternalStore(subscribe, () => (sessionId ? compactionProgress.has(sessionId) : false))
}
