import type { SessionAction } from '../session/action-gates'
import type { StructureGuardFlag } from './session-structure-command'
import type { Message } from '../types'
import type { SessionBranchPageRequest } from './session-transcript-source'

export interface ForkCommandIdentity {
  seedListId: string
  storedListId: string
  newListId: string
  createdAt: number
}

interface ForkCommandGuard {
  guard?: {
    action: SessionAction
    compactionRunning?: StructureGuardFlag
    activeGenerationMessageIds?: ReadonlySet<string>
  }
}

export type SessionForkOperation = ForkCommandGuard &
  (
    | { action: 'fork-create'; pivotId: string; identity: ForkCommandIdentity; append?: Message[] }
    | {
        action: 'fork-switch'
        pivotId: string
        target: 'next' | 'prev' | number | { branchId: string }
        branchPage?: SessionBranchPageRequest
      }
    | { action: 'fork-delete'; pivotId: string }
    | {
        action: 'fork-save-resend'
        targetMessageId: string
        replacement: Message
        expectedContentParts?: Message['contentParts']
        identity: ForkCommandIdentity
        append?: Message[]
      }
    | { action: 'fork-expand'; pivotId: string }
  )
