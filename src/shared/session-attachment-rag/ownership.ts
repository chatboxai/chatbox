import type { SessionAttachmentOwnershipClaim, SessionAttachmentRagMaintenanceScope } from '../types'

export type AttachmentOwnershipTransfer = {
  attachmentId: number
  messageId: string
}

export type AttachmentOwnershipRow = {
  id: number
  sessionId: string
  messageId: string
}

export type OrphanCleanupPlan = {
  deleteIds: number[]
  repairs: SessionAttachmentOwnershipClaim[]
}

/**
 * Decide what an orphan sweep does with each indexed attachment row. A row is
 * only deleted once nothing reaches it: an unreachable owner alone is not
 * enough, because Save & Resend versioning copies a `sessionAttachmentId` into
 * a replacement message, so deleting the original prompt can leave a live
 * message pointing at a row owned by a dead one. Such rows are rebound to the
 * message that still claims them, which also repairs ownership when the rebind
 * at removal time never landed.
 */
export function planOrphanCleanup(
  rows: AttachmentOwnershipRow[],
  scope: SessionAttachmentRagMaintenanceScope
): OrphanCleanupPlan {
  const liveSessionIds = new Set(scope.sessionIds)
  const liveMessageIds = new Set(scope.messageIds)

  const claims = new Map<number, SessionAttachmentOwnershipClaim>()
  for (const claim of scope.attachmentReferences) {
    if (!claims.has(claim.attachmentId) && liveSessionIds.has(claim.sessionId) && liveMessageIds.has(claim.messageId)) {
      claims.set(claim.attachmentId, claim)
    }
  }

  const deleteIds: number[] = []
  const repairs: SessionAttachmentOwnershipClaim[] = []
  for (const row of rows) {
    if (liveSessionIds.has(row.sessionId) && liveMessageIds.has(row.messageId)) {
      continue
    }
    const claim = claims.get(row.id)
    if (claim) {
      repairs.push(claim)
      continue
    }
    deleteIds.push(row.id)
  }
  return { deleteIds, repairs }
}
