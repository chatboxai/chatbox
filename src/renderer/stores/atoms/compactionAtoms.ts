import type { CompactionSegmentProgress } from '@chatbox/core/application/context'
import { atom, getDefaultStore } from 'jotai'

export type CompactionStatus = 'idle' | 'running' | 'completed' | 'failed'

export interface CompactionUIState {
  status: CompactionStatus
  error: string | null
  streamingText: string
  summaryMessageId: string | null
  /** Set while a history too long for one summary request is compacted in segments. */
  segment?: CompactionSegmentProgress
  /** Custom summary prompt of the failed request, reused when the user retries it. */
  retryPrompt?: string
  /** Target of a failed "compact up to here" request; Retry compacts through the same message again. */
  retryTargetMessageId?: string
}

const defaultCompactionUIState: CompactionUIState = {
  status: 'idle',
  error: null,
  streamingText: '',
  summaryMessageId: null,
}

export const compactionUIStateMapAtom = atom<Record<string, CompactionUIState>>({})

export function getCompactionUIState(sessionId: string): CompactionUIState {
  const store = getDefaultStore()
  const stateMap = store.get(compactionUIStateMapAtom)
  return stateMap[sessionId] ?? defaultCompactionUIState
}

export function setCompactionUIState(sessionId: string, state: Partial<CompactionUIState>): void {
  const store = getDefaultStore()
  const currentMap = store.get(compactionUIStateMapAtom)
  const currentState = currentMap[sessionId] ?? defaultCompactionUIState
  store.set(compactionUIStateMapAtom, {
    ...currentMap,
    [sessionId]: {
      ...currentState,
      ...state,
    },
  })
}
