import type { BlobStoragePort, Message } from '@chatbox/core'
import { textToBase64 } from '../utils/base64'
import {
  MAX_WORKSPACE_BYTES,
  MAX_WORKSPACE_FILES,
  sessionDirectoryName,
  validateWorkspaceFiles,
  type WorkspaceFiles,
  workspaceSegment,
} from './workspace-path'

export class WorkspaceAttachmentCapacityError extends Error {
  constructor() {
    super('Workspace attachment capacity exceeded')
  }
}

export type WorkspaceAttachment = { id?: string; name: string; storageKey?: string; rawStorageKey?: string }

export interface WorkspaceSeedResult {
  /** Library files that are not in the workspace because they do not fit. */
  unplaced: WorkspaceAttachment[]
}

export type AttachmentMessage = {
  files?: ReadonlyArray<WorkspaceAttachment>
  /** A compaction summary's references to covered files, which stay readable in the workspace. */
  compactedFiles?: ReadonlyArray<WorkspaceAttachment>
  contentParts: readonly Message['contentParts'][number][]
}
export type AttachmentMessages = Iterable<AttachmentMessage> | AsyncIterable<AttachmentMessage>

/**
 * The workspace path an uploaded file is copied to, or undefined for a file without stored content
 * and for an offloaded tool result, which stays out of the workspace.
 */
export function workspaceInputPath(attachment: WorkspaceAttachment): string | undefined {
  const key = attachment.rawStorageKey ?? attachment.storageKey
  if (!key || key.startsWith('tool-result:')) return undefined
  const name = workspaceSegment(attachment.name).slice(-100) || 'attachment'
  return `input/${sessionDirectoryName(attachment.id ?? key).slice(0, 80)}-${name}`
}

/** Session library files outside the window are copied here; the copies can be rebuilt from storage. */
export const WORKSPACE_LIBRARY_DIRECTORY = 'input/library/'

/** The reclaimable workspace path a session library file outside the window is copied to. */
export function workspaceLibraryPath(attachment: WorkspaceAttachment): string | undefined {
  const path = workspaceInputPath(attachment)
  return path && `${WORKSPACE_LIBRARY_DIRECTORY}${path.slice('input/'.length)}`
}

export interface WorkspaceInputPlan {
  /** New files to write. */
  files: WorkspaceFiles
  /** Library copies under input/library/ to delete before writing, to make room for `files`. */
  removed: string[]
  /**
   * Library files left out of the workspace for lack of room. Once no file slot is left their content
   * is not read, so a file whose stored content is gone may be listed too.
   */
  unplaced: WorkspaceAttachment[]
}

/**
 * Plan the workspace inputs before any write so an oversized batch leaves the workspace intact.
 * Message attachments must fit at their window path. They may take the room of library copies under
 * input/library/, which are deleted and reported as unplaced, so library files never block a send;
 * attachments that do not fit even then reject the plan. `library` files are copied to
 * input/library/ after them while they fit, replacing only copies the library no longer holds.
 */
export async function planWorkspaceInputs(
  existing: WorkspaceFiles,
  messages: AttachmentMessages,
  blobs: BlobStoragePort,
  hash: (value: string) => Promise<string>,
  library: Iterable<WorkspaceAttachment> = []
): Promise<WorkspaceInputPlan> {
  const libraryFiles = [...library]
  const pending: WorkspaceFiles = Object.create(null)
  const removed = new Set<string>()
  const unplaced: WorkspaceAttachment[] = []
  const byteLength = (base64: string) =>
    (base64.length * 3) / 4 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0)
  let bytes = Object.values(existing).reduce((total, file) => total + byteLength(file.base64), 0)
  let count = Object.keys(existing).length
  const present = (path: string) => path in pending || (path in existing && !removed.has(path))
  const remove = (path: string) => {
    bytes -= byteLength(existing[path].base64)
    count -= 1
    removed.add(path)
  }
  const held = new Set(libraryFiles.map(workspaceLibraryPath))
  const libraryCopies = Object.keys(existing).filter((path) => path.startsWith(WORKSPACE_LIBRARY_DIRECTORY))
  // Copies the library no longer holds go first, then the library's own copies.
  const reclaimable = [
    ...libraryCopies.filter((path) => !held.has(path)),
    ...libraryCopies.filter((path) => held.has(path)),
  ]
  const fits = (size: number) => count + 1 <= MAX_WORKSPACE_FILES && bytes + size <= MAX_WORKSPACE_BYTES
  const makeRoom = (size: number, staleOnly: boolean) => {
    for (const path of reclaimable) {
      if (fits(size)) break
      if (removed.has(path) || (staleOnly && held.has(path))) continue
      remove(path)
    }
    return fits(size)
  }
  /** Adds a required input or throws; returns false for a library file that does not fit. */
  const addInput = (path: string, base64: string, optional = false): boolean => {
    if (present(path)) return true
    const valid = () => {
      try {
        validateWorkspaceFiles({ [path]: { base64 } })
        return true
      } catch (error) {
        if (optional) return false
        throw error
      }
    }
    // A library file is validated first so an invalid one frees no room.
    if (optional && !valid()) return false
    const size = byteLength(base64)
    if (!makeRoom(size, optional)) {
      if (optional) return false
      throw new WorkspaceAttachmentCapacityError()
    }
    if (!optional) valid()
    bytes += size
    count += 1
    pending[path] = { base64 }
    return true
  }
  const readAttachment = async (key: string) => {
    const value = await blobs.get(key)
    if (value === null) return null
    const data = /^data:[^,]*;base64,([\s\S]*)$/.exec(value)
    return data ? data[1] : textToBase64(value)
  }
  for await (const message of messages) {
    for (const attachment of [...(message.files ?? []), ...(message.compactedFiles ?? [])]) {
      const key = attachment.rawStorageKey ?? attachment.storageKey
      const path = workspaceInputPath(attachment)
      if (!key || !path || present(path)) continue
      const base64 = await readAttachment(key)
      if (base64 === null) continue
      // The window copy replaces a library copy of the same file.
      const copy = workspaceLibraryPath(attachment)
      if (copy && copy in existing && !removed.has(copy)) remove(copy)
      addInput(path, base64)
    }
    for (const part of message.contentParts) {
      if (part.type !== 'image') continue
      const identity = await hash(part.storageKey)
      if (
        [...Object.keys(existing), ...Object.keys(pending)].some((path) => path.startsWith(`input/image-${identity}.`))
      )
        continue
      const value = await blobs.get(part.storageKey)
      if (value === null) continue
      const data = /^data:(image\/[^;,]+)(?:;[^,]*)?;base64,([\s\S]*)$/i.exec(value)
      if (!data) throw new Error('Image attachment is not a local encoded image')
      const extension =
        (
          {
            'image/jpeg': 'jpg',
            'image/png': 'png',
            'image/webp': 'webp',
            'image/gif': 'gif',
            'image/heic': 'heic',
          } as Record<string, string>
        )[data[1].toLowerCase()] ?? 'img'
      addInput(`input/image-${identity}.${extension}`, data[2])
    }
  }
  const staleLeft = () => reclaimable.some((path) => !held.has(path) && !removed.has(path))
  for (const attachment of libraryFiles) {
    const key = attachment.rawStorageKey ?? attachment.storageKey
    const windowPath = workspaceInputPath(attachment)
    const path = workspaceLibraryPath(attachment)
    if (!key || !windowPath || !path || present(windowPath) || present(path)) continue
    // Without a free slot nothing more fits, so the content is not read.
    if (removed.has(path) || (count >= MAX_WORKSPACE_FILES && !staleLeft())) {
      unplaced.push(attachment)
      continue
    }
    const base64 = await readAttachment(key)
    if (base64 === null) continue
    if (!addInput(path, base64, true)) unplaced.push(attachment)
  }
  return { files: pending, removed: [...removed], unplaced }
}

/**
 * Collect the new attachments of a send-time preflight. Message attachments must fit, taking the room
 * of library copies when needed; `library` files are added while they fit.
 */
export async function collectWorkspaceInputs(
  existing: WorkspaceFiles,
  messages: AttachmentMessages,
  blobs: BlobStoragePort,
  hash: (value: string) => Promise<string>,
  library: Iterable<WorkspaceAttachment> = []
): Promise<WorkspaceFiles> {
  return (await planWorkspaceInputs(existing, messages, blobs, hash, library)).files
}

const UNPLACED_NAMES_SHOWN = 20

/** Model instruction naming the session files the workspace could not hold, or '' when every file fits. */
export function describeUnplacedLibraryFiles(unplaced: readonly WorkspaceAttachment[]): string {
  if (!unplaced.length) return ''
  const names = unplaced.slice(0, UNPLACED_NAMES_SHOWN).map((file) => file.name)
  const more = unplaced.length - names.length
  return `\n${unplaced.length} session files from earlier turns, threads, or branches are not in the workspace because it is full: ${names.join(', ')}${more > 0 ? `, and ${more} more` : ''}. Workspace tools cannot read them. If one is needed, tell the user and ask them to attach it to a new message.`
}
