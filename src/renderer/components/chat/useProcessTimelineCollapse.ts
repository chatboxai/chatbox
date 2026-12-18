import type { SessionMode } from '@chatbox/core/session/mode-policy'
import { type Dispatch, type SetStateAction, useCallback, useEffect, useState } from 'react'

const rememberedCollapse = new Map<string, boolean>()
const MAX_REMEMBERED_MESSAGES = 1000

export function useProcessTimelineCollapse(
  sessionMode: SessionMode | undefined,
  generating: boolean | undefined,
  messageKey?: string
): [boolean, Dispatch<SetStateAction<boolean>>] {
  const defaultCollapsed = sessionMode === 'work'
  const initialCollapsed = messageKey ? (rememberedCollapse.get(messageKey) ?? defaultCollapsed) : defaultCollapsed
  const [state, setState] = useState({ messageKey, collapsed: initialCollapsed })
  const collapsed = state.messageKey === messageKey ? state.collapsed : initialCollapsed
  if (state.messageKey !== messageKey) {
    setState({ messageKey, collapsed: initialCollapsed })
  }

  const setCollapsed = useCallback<Dispatch<SetStateAction<boolean>>>(
    (next) => {
      setState((previous) => ({
        messageKey,
        collapsed: typeof next === 'function' ? next(previous.collapsed) : next,
      }))
    },
    [messageKey]
  )

  useEffect(() => {
    if (sessionMode === 'work' && generating) {
      setCollapsed(true)
    }
  }, [generating, sessionMode, setCollapsed])

  useEffect(() => {
    if (!messageKey) return
    rememberedCollapse.delete(messageKey)
    rememberedCollapse.set(messageKey, collapsed)
    if (rememberedCollapse.size > MAX_REMEMBERED_MESSAGES) {
      const oldest = rememberedCollapse.keys().next().value
      if (oldest !== undefined) rememberedCollapse.delete(oldest)
    }
  }, [messageKey, collapsed])

  return [collapsed, setCollapsed]
}
