// @vitest-environment jsdom
import { describe, expect, test } from 'vitest'
import { normalizeSessionKnowledgeBaseMap, normalizeSessionKnowledgeBases, uiStore } from './uiStore'

describe('uiStore multi-knowledge-base persistence and actions', () => {
  test('normalizes legacy single-object entries and arrays while deduplicating IDs', () => {
    expect(normalizeSessionKnowledgeBases(undefined)).toEqual([])
    expect(normalizeSessionKnowledgeBases({ id: 2, name: 'Legacy KB' })).toEqual([{ id: 2, name: 'Legacy KB' }])
    expect(
      normalizeSessionKnowledgeBases([
        { id: 2, name: 'First' },
        { id: 3, name: 'Second' },
        { id: 2, name: 'Duplicate' },
        { id: -1, name: 'Invalid' },
      ])
    ).toEqual([
      { id: 2, name: 'First' },
      { id: 3, name: 'Second' },
    ])

    expect(
      normalizeSessionKnowledgeBaseMap({
        s1: { id: 1, name: 'Legacy Single' },
        s2: [
          { id: 2, name: 'Multi A' },
          { id: 3, name: 'Multi B' },
        ],
        s3: [],
      })
    ).toEqual({
      s1: [{ id: 1, name: 'Legacy Single' }],
      s2: [
        { id: 2, name: 'Multi A' },
        { id: 3, name: 'Multi B' },
      ],
    })
  })

  test('toggles multiple knowledge bases on a session and cleans up empty entries', () => {
    const sid = 'session-multi-kb-test'
    uiStore.getState().removeSessionKnowledgeBase(sid)

    uiStore.getState().toggleSessionKnowledgeBase(sid, { id: 10, name: 'KB A' })
    uiStore.getState().toggleSessionKnowledgeBase(sid, { id: 20, name: 'KB B' })
    expect(uiStore.getState().sessionKnowledgeBaseMap[sid]).toEqual([
      { id: 10, name: 'KB A' },
      { id: 20, name: 'KB B' },
    ])

    uiStore.getState().toggleSessionKnowledgeBase(sid, { id: 10, name: 'KB A' })
    expect(uiStore.getState().sessionKnowledgeBaseMap[sid]).toEqual([{ id: 20, name: 'KB B' }])

    uiStore.getState().toggleSessionKnowledgeBase(sid, { id: 20, name: 'KB B' })
    expect(uiStore.getState().sessionKnowledgeBaseMap[sid]).toBeUndefined()
  })

  test('rejects boolean or array IDs and prunes deleted knowledge bases across sessions and draft state', () => {
    expect(
      normalizeSessionKnowledgeBases([
        { id: true, name: 'Bad' },
        { id: [1], name: 'AlsoBad' },
      ])
    ).toEqual([])
    expect(normalizeSessionKnowledgeBaseMap([{ id: 1, name: 'CorruptArray' }])).toEqual({})

    uiStore.getState().setSessionKnowledgeBases('s-prune', [
      { id: 7, name: 'Keep' },
      { id: 8, name: 'DeleteMe' },
    ])
    uiStore.getState().setNewSessionState({ knowledgeBases: [{ id: 8, name: 'DeleteMe' }] })
    uiStore.getState().pruneDeletedKnowledgeBase(8)

    expect(uiStore.getState().sessionKnowledgeBaseMap['s-prune']).toEqual([{ id: 7, name: 'Keep' }])
    expect(uiStore.getState().newSessionState.knowledgeBases).toBeUndefined()
    uiStore.getState().removeSessionKnowledgeBase('s-prune')
  })
})
