import { describe, expect, it } from 'vitest'
import type { SessionAttachmentOwnershipClaim } from '../types'
import { planOrphanCleanup } from './ownership'

describe('planOrphanCleanup', () => {
  const scope = (attachmentReferences: SessionAttachmentOwnershipClaim[]) => ({
    sessionIds: ['session-1'],
    messageIds: ['live'],
    attachmentReferences,
  })

  it('keeps rows whose owner is still live', () => {
    expect(planOrphanCleanup([{ id: 7, sessionId: 'session-1', messageId: 'live' }], scope([]))).toEqual({
      deleteIds: [],
      repairs: [],
    })
  })

  it('deletes rows nothing references any more', () => {
    expect(planOrphanCleanup([{ id: 7, sessionId: 'session-1', messageId: 'gone' }], scope([]))).toEqual({
      deleteIds: [7],
      repairs: [],
    })
  })

  it('repairs rows a live message still claims instead of deleting them', () => {
    expect(
      planOrphanCleanup(
        [{ id: 7, sessionId: 'session-1', messageId: 'gone' }],
        scope([{ attachmentId: 7, sessionId: 'session-1', messageId: 'live' }])
      )
    ).toEqual({
      deleteIds: [],
      repairs: [{ attachmentId: 7, sessionId: 'session-1', messageId: 'live' }],
    })
  })

  it('deletes rows whose session is gone even when a stale claim names them', () => {
    expect(
      planOrphanCleanup(
        [{ id: 7, sessionId: 'deleted-session', messageId: 'live' }],
        scope([{ attachmentId: 7, sessionId: 'deleted-session', messageId: 'live' }])
      )
    ).toEqual({ deleteIds: [7], repairs: [] })
  })
})
