import {
  sandboxAttachmentIdentity,
  sandboxAttachmentRelPath,
  toSandboxSeedAttachment,
} from '@shared/sandbox/attachment-path'
import { getToolResultImageReference } from '@shared/tool-result-image'
import { getWorkArtifacts } from '@shared/work-artifacts'
import type { SessionContextSeedAttachment } from '../ports/session-context-source'
import type { ResourceReference } from '../resources'
import type { Message } from '../types/session'
import { SeedAttachmentCollector } from './context-path-facts'

/**
 * A session owns one resource library shared by all of its threads and branches.
 * Messages keep their references; the library records every resource any of the
 * session's messages has referenced, and survives deletion of those messages.
 * Bytes stay in the blob store; entries hold keys and display names only.
 */
export const SESSION_RESOURCE_LIBRARY_FORMAT = 1

export type SessionResourceKind = 'file' | 'link' | 'tool-result' | 'image' | 'artifact'

export interface SessionResourceEntry {
  /** Stable identity within the session: `kind:` plus a key-derived identity. */
  id: string
  kind: SessionResourceKind
  storageKey?: string
  rawStorageKey?: string
  /** Desktop file attached by local path; read through `local:<path>`. */
  localPath?: string
  name?: string
  /** The message file id, which is part of the historical sandbox identity. */
  fileId?: string
  mimeType?: string
  /** Session-retrieval uploads are seeded but never exposed to `read_file`. */
  retrieval?: boolean
  /** First registration time; registration never overwrites an existing entry. */
  registeredAt: number
}

/** Stored library state. `verifiedRevision` stamps the revision whose rows it is complete for. */
export interface SessionResourceLibraryRead {
  formatVersion: number | null
  verifiedRevision: number | null
  entries: SessionResourceEntry[]
}

export interface SessionResourceLibraryCommit {
  sessionId: string
  /** Entries are inserted when absent. The marker is stamped only while the head still matches. */
  expectedRevision: number
  entries: readonly SessionResourceEntry[]
}

/** Optional row-store capability; stores without it make consumers fall back to path facts. */
export interface SessionResourceLibraryStorePort {
  readResourceLibrary(sessionId: string): Promise<SessionResourceLibraryRead | null>
  /** Returns whether the library was stamped as complete for `expectedRevision`. */
  commitResourceLibrary(commit: SessionResourceLibraryCommit): Promise<boolean>
}

/** What generation consumers need from a library, independent of the history path. */
export interface SessionResourceLibraryView {
  sessionId: string
  revision: number
  entries: SessionResourceEntry[]
  /** Sandbox seeds, one per sandbox destination. */
  sandboxSeedAttachments: SessionContextSeedAttachment[]
  /** Keys `read_file` may resolve for this session. */
  fileResourceKeys: string[]
  imageStorageKeys: string[]
}

/** Sandbox destination of an upload; also its library identity. */
export function fileResourceDestination(file: {
  name: string
  storageKey?: string
  rawStorageKey?: string
  id?: string
}) {
  return sandboxAttachmentRelPath(file.name, sandboxAttachmentIdentity(file))
}

type LegacyMessage = Message & { pictures?: Array<{ storageKey?: string }> }

/** Every resource a message references, in message order. Mirrors message facts and GC references. */
export function collectMessageResources(
  message: Message,
  registeredAt = message.timestamp ?? 0
): SessionResourceEntry[] {
  const entries = new Map<string, SessionResourceEntry>()
  const add = (entry: Omit<SessionResourceEntry, 'registeredAt'>) => {
    if (!entries.has(entry.id)) entries.set(entry.id, { ...entry, registeredAt })
  }
  const image = (storageKey: string | undefined, mimeType?: string) => {
    if (storageKey) add({ id: `image:${storageKey}`, kind: 'image', storageKey, ...(mimeType ? { mimeType } : {}) })
  }
  for (const picture of (message as LegacyMessage).pictures ?? []) image(picture.storageKey)
  for (const file of [...(message.files ?? []), ...(message.compactedFiles ?? [])]) {
    if (!file.storageKey && !file.rawStorageKey && !file.localPath) continue
    const seed = toSandboxSeedAttachment(file)
    add({
      id: `file:${fileResourceDestination(seed)}`,
      kind: 'file',
      name: file.name,
      ...(file.storageKey ? { storageKey: file.storageKey } : {}),
      ...(file.rawStorageKey ? { rawStorageKey: file.rawStorageKey } : {}),
      ...(file.localPath ? { localPath: file.localPath } : {}),
      ...(file.id ? { fileId: file.id } : {}),
      ...(file.fileType ? { mimeType: file.fileType } : {}),
      ...(file.ragMode === 'session-retrieval' ? { retrieval: true } : {}),
    })
  }
  for (const link of [...(message.links ?? []), ...(message.compactedLinks ?? [])]) {
    if (link.storageKey)
      add({ id: `link:${link.storageKey}`, kind: 'link', storageKey: link.storageKey, name: link.title || link.url })
  }
  for (const part of message.contentParts ?? []) {
    if (part.type === 'image') image(part.storageKey)
    if (part.type !== 'tool-call') continue
    for (const artifact of getWorkArtifacts(part)) {
      if (artifact.storageKey)
        add({
          id: `artifact:${artifact.storageKey}`,
          kind: 'artifact',
          storageKey: artifact.storageKey,
          name: artifact.name,
          mimeType: artifact.mimeType,
        })
    }
    if (part.resultStorageKey)
      add({ id: `tool-result:${part.resultStorageKey}`, kind: 'tool-result', storageKey: part.resultStorageKey })
    const toolImage = getToolResultImageReference(part)
    if (toolImage) image(toolImage.storageKey, toolImage.mediaType)
  }
  return [...entries.values()]
}

/** Library entries of many messages, first registration wins. */
export function collectResourceEntries(messages: Iterable<Message>): SessionResourceEntry[] {
  const entries = new Map<string, SessionResourceEntry>()
  for (const message of messages)
    for (const entry of collectMessageResources(message)) if (!entries.has(entry.id)) entries.set(entry.id, entry)
  return [...entries.values()]
}

export function compareResourceEntries(left: SessionResourceEntry, right: SessionResourceEntry): number {
  return left.registeredAt - right.registeredAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
}

/** The key `read_file` resolves for an entry, if the entry is readable. */
export function readableResourceKey(entry: SessionResourceEntry): string | undefined {
  if (entry.kind === 'link' || entry.kind === 'tool-result') return entry.storageKey
  if (entry.kind !== 'file' || entry.retrieval) return undefined
  return entry.storageKey ?? (entry.localPath ? `local:${entry.localPath}` : undefined)
}

export function resourceLibraryView(
  sessionId: string,
  revision: number,
  stored: readonly SessionResourceEntry[]
): SessionResourceLibraryView {
  const entries = [...stored].sort(compareResourceEntries)
  const seeds: SessionContextSeedAttachment[] = []
  const destinations = new Set<string>()
  const readable = new Set<string>()
  const images = new Set<string>()
  for (const entry of entries) {
    if (entry.kind === 'file') {
      const seed = toSandboxSeedAttachment({
        name: entry.name ?? 'file',
        storageKey: entry.storageKey,
        rawStorageKey: entry.rawStorageKey,
        id: entry.fileId,
      })
      const destination = fileResourceDestination(seed)
      if (!destinations.has(destination)) {
        destinations.add(destination)
        seeds.push(seed)
      }
    }
    if (entry.kind === 'image' && entry.storageKey) images.add(entry.storageKey)
    const key = readableResourceKey(entry)
    if (key) readable.add(key)
  }
  return {
    sessionId,
    revision,
    entries,
    sandboxSeedAttachments: seeds,
    fileResourceKeys: [...readable],
    imageStorageKeys: [...images],
  }
}

/** Blob references an entry keeps alive for orphan cleanup. */
export function resourceEntryReferences(entry: SessionResourceEntry, sessionId: string): ResourceReference[] {
  const references: ResourceReference[] = []
  if (entry.kind === 'file') {
    if (entry.storageKey)
      references.push({
        storageKey: entry.storageKey,
        kind: 'parsed-attachment',
        sessionId,
        mimeType: 'text/plain',
        filename: entry.name,
      })
    if (entry.rawStorageKey)
      references.push({
        storageKey: entry.rawStorageKey,
        kind: 'raw-attachment',
        sessionId,
        mimeType: entry.mimeType,
        filename: entry.name,
      })
    return references
  }
  if (!entry.storageKey) return references
  const kind: ResourceReference['kind'] =
    entry.kind === 'link'
      ? 'parsed-link'
      : entry.kind === 'tool-result'
        ? 'tool-result'
        : entry.kind === 'artifact'
          ? 'raw-attachment'
          : 'image'
  references.push({
    storageKey: entry.storageKey,
    kind,
    sessionId,
    ...(entry.mimeType ? { mimeType: entry.mimeType } : {}),
    ...(entry.kind === 'artifact' && entry.name ? { filename: entry.name } : {}),
  })
  return references
}

/** Validates a stored entry; malformed rows are ignored rather than trusted. */
export function isSessionResourceEntry(value: unknown): value is SessionResourceEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as Record<string, unknown>
  const optionalString = (key: string) => entry[key] === undefined || typeof entry[key] === 'string'
  return (
    typeof entry.id === 'string' &&
    ['file', 'link', 'tool-result', 'image', 'artifact'].includes(entry.kind as string) &&
    typeof entry.registeredAt === 'number' &&
    optionalString('storageKey') &&
    optionalString('rawStorageKey') &&
    optionalString('localPath') &&
    optionalString('name') &&
    optionalString('fileId') &&
    optionalString('mimeType') &&
    (entry.retrieval === undefined || typeof entry.retrieval === 'boolean')
  )
}

/**
 * Sandbox seeds of the session library followed by any path seeds it does not hold yet,
 * one per sandbox destination. Library seeds come first so their registration wins.
 */
export function mergeSeedAttachments(
  library: readonly SessionContextSeedAttachment[] | undefined,
  path: readonly SessionContextSeedAttachment[] | undefined
): SessionContextSeedAttachment[] {
  const collector = new SeedAttachmentCollector([])
  collector.add(library ?? [])
  collector.add(path ?? [])
  return collector.seeds
}

/** Keys readable through `read_file`: the session library united with path keys. */
export function mergeResourceKeys(
  library: readonly string[] | undefined,
  path: readonly string[] | undefined
): string[] {
  return [...new Set([...(library ?? []), ...(path ?? [])])]
}

/** File facts of a library view or of a path (`SessionContextBeforeTarget`). */
export interface SessionFileResourceFacts {
  sandboxSeedAttachments?: readonly SessionContextSeedAttachment[]
  fileResourceKeys?: readonly string[]
}

export interface SessionFileResources {
  /** Sandbox seeds, library first, one per sandbox destination. */
  seeds: SessionContextSeedAttachment[]
  /** Keys `read_file` may resolve, library first, without duplicates. */
  keys: string[]
}

/**
 * The files a generation may use: the session library united with the path's facts.
 * A verified library leaves the path's facts empty, so every consumer reads both through here.
 */
export function sessionFileResources(
  resources: SessionFileResourceFacts | undefined,
  history: SessionFileResourceFacts | undefined
): SessionFileResources {
  return {
    seeds: mergeSeedAttachments(resources?.sandboxSeedAttachments, history?.sandboxSeedAttachments),
    keys: mergeResourceKeys(resources?.fileResourceKeys, history?.fileResourceKeys),
  }
}
