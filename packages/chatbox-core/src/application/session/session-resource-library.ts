import { SessionRowConflictError, type SessionRowStorePort } from '../../ports/session-row-store'
import {
  collectMessageResources,
  resourceLibraryView,
  SESSION_RESOURCE_LIBRARY_FORMAT,
  type SessionResourceEntry,
  type SessionResourceLibraryRead,
  type SessionResourceLibraryView,
} from '../../session/resource-library'
import { throwIfAborted } from '../../utils/abort'

const REBUILD_ATTEMPTS = 3

export function isVerifiedResourceLibrary(
  stored: SessionResourceLibraryRead | null | undefined,
  revision: number
): boolean {
  return Boolean(
    stored && stored.formatVersion === SESSION_RESOURCE_LIBRARY_FORMAT && stored.verifiedRevision === revision
  )
}

/**
 * The session's resource library at its current revision. A library verified for the
 * current revision is returned without reading message rows. Otherwise (sessions written
 * before the library existed, bulk imports, copies, restores) it is rebuilt once from the
 * session's message references, united with what is already registered, and stamped
 * under a revision guard. Returns null when the store has no library or the rebuild
 * keeps losing to concurrent commits; callers then fall back to path facts.
 */
export async function ensureSessionResourceLibrary(
  rows: SessionRowStorePort,
  sessionId: string,
  signal?: AbortSignal
): Promise<SessionResourceLibraryView | null> {
  if (!rows.readResourceLibrary || !rows.commitResourceLibrary) return null
  for (let attempt = 0; attempt < REBUILD_ATTEMPTS; attempt++) {
    throwIfAborted(signal)
    const stored = await rows.readResourceLibrary(sessionId)
    // Read the head after the library: an unchanged revision means the library read belongs to it.
    const commit = await rows.readCommit(sessionId)
    if (!commit) return null
    if (stored && isVerifiedResourceLibrary(stored, commit.revision))
      return resourceLibraryView(sessionId, commit.revision, stored.entries)
    const entries = new Map<string, SessionResourceEntry>()
    for (const entry of stored?.entries ?? []) entries.set(entry.id, entry)
    try {
      for await (const row of rows.iterateRows({ sessionId, expectedRevision: commit.revision, signal })) {
        if (row.kind !== 'message') continue
        if (row.message.sessionId !== sessionId || row.message.message.id !== row.message.messageId)
          throw new Error('Resource library rebuild identity mismatch')
        for (const entry of collectMessageResources(row.message.message))
          if (!entries.has(entry.id)) entries.set(entry.id, entry)
      }
      const values = [...entries.values()]
      if (await rows.commitResourceLibrary({ sessionId, expectedRevision: commit.revision, entries: values }))
        return resourceLibraryView(sessionId, commit.revision, values)
    } catch (error) {
      if (!(error instanceof SessionRowConflictError)) throw error
    }
  }
  return null
}
