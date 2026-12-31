import { useCallback, useMemo } from 'react'
import { normalizeSessionKnowledgeBases, type SessionKnowledgeBaseRef, useUIStore } from '@/stores/uiStore'

export function useKnowledgeBase({ isNewSession, sessionId }: { isNewSession: boolean; sessionId?: string }) {
  const currentSessionId = sessionId

  const rawSelected = useUIStore((s) =>
    isNewSession
      ? s.newSessionState.knowledgeBases
      : currentSessionId
        ? s.sessionKnowledgeBaseMap[currentSessionId]
        : undefined
  )
  const setNewSessionState = useUIStore((s) => s.setNewSessionState)
  const setSessionKnowledgeBases = useUIStore((s) => s.setSessionKnowledgeBases)
  const toggleSessionKnowledgeBase = useUIStore((s) => s.toggleSessionKnowledgeBase)
  const removeSessionKnowledgeBase = useUIStore((s) => s.removeSessionKnowledgeBase)

  const knowledgeBases = useMemo<SessionKnowledgeBaseRef[]>(
    () => normalizeSessionKnowledgeBases(rawSelected),
    [rawSelected]
  )

  const setKnowledgeBases = useCallback(
    (values: SessionKnowledgeBaseRef[]) => {
      const normalized = normalizeSessionKnowledgeBases(values)
      if (isNewSession) {
        setNewSessionState((prev) => ({
          ...prev,
          knowledgeBases: normalized.length > 0 ? normalized : undefined,
        }))
      } else if (currentSessionId) {
        setSessionKnowledgeBases(currentSessionId, normalized)
      }
    },
    [currentSessionId, isNewSession, setNewSessionState, setSessionKnowledgeBases]
  )

  const toggleKnowledgeBase = useCallback(
    (value: SessionKnowledgeBaseRef) => {
      const valid = normalizeSessionKnowledgeBases([value])[0]
      if (!valid) {
        return
      }
      if (isNewSession) {
        setNewSessionState((prev) => {
          const existing = normalizeSessionKnowledgeBases(prev.knowledgeBases)
          const exists = existing.some((item) => item.id === valid.id)
          const next = exists ? existing.filter((item) => item.id !== valid.id) : [...existing, valid]
          return {
            ...prev,
            knowledgeBases: next.length > 0 ? next : undefined,
          }
        })
      } else if (currentSessionId) {
        toggleSessionKnowledgeBase(currentSessionId, valid)
      }
    },
    [currentSessionId, isNewSession, setNewSessionState, toggleSessionKnowledgeBase]
  )

  const clearKnowledgeBases = useCallback(() => {
    if (isNewSession) {
      setNewSessionState((prev) => ({ ...prev, knowledgeBases: undefined }))
    } else if (currentSessionId) {
      removeSessionKnowledgeBase(currentSessionId)
    }
  }, [currentSessionId, isNewSession, removeSessionKnowledgeBase, setNewSessionState])

  return {
    knowledgeBases,
    setKnowledgeBases,
    toggleKnowledgeBase,
    clearKnowledgeBases,
  }
}
