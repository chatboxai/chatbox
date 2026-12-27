import type { BlobStoragePort, Message } from '@chatbox/core'
import type { WorkArtifact } from '../work-artifacts'
import type { WorkspaceAttachment, WorkspaceSeedResult } from './workspace-inputs'
import type { WorkspaceFiles } from './workspace-path'

export type { WorkspaceSeedResult }

export interface LocalWorkspacePort {
  snapshot(sessionId: string): Promise<WorkspaceFiles>
  /** Writes files and deletes paths from an earlier snapshot; input/ and artifacts/ stay read-only. */
  commit(sessionId: string, files: WorkspaceFiles, signal: AbortSignal, deleted?: readonly string[]): Promise<void>
  readText(sessionId: string, path: string): Promise<string>
  readBase64(sessionId: string, path: string): Promise<string>
  deliver(sessionId: string, path: string): Promise<WorkArtifact>
}

export interface LocalWorkspaceSeedPort {
  /**
   * Copies the messages' attachments into input/, then the `library` files that still fit into
   * input/library/. Library copies persist across generations but are rebuilt from storage, so message
   * attachments replace them when the workspace is full; message attachments that do not fit even
   * then reject the whole seed.
   */
  seed(
    sessionId: string,
    messages: Message[],
    blobs: BlobStoragePort,
    library?: readonly WorkspaceAttachment[]
  ): Promise<WorkspaceSeedResult>
}
