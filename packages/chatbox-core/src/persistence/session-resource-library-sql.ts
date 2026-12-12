import { v4 as uuid } from 'uuid'
import { SessionRowConflictError } from '../ports/session-row-store'
import {
  isSessionResourceEntry,
  SESSION_RESOURCE_LIBRARY_FORMAT,
  type SessionResourceEntry,
  type SessionResourceLibraryCommit,
  type SessionResourceLibraryRead,
} from '../session/resource-library'
import type { SessionRowSqlDatabase, SessionRowSqlStatement } from './session-row-sql-encoding'

/**
 * Additive tables: older builds ignore them, and every row publication they make
 * advances the session revision past `verified_revision`, which forces a rebuild.
 */
export const SESSION_RESOURCE_LIBRARY_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS session_resources (
  session_id TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  entry_json TEXT NOT NULL,
  PRIMARY KEY (session_id, resource_id)
);
CREATE TABLE IF NOT EXISTS session_resources_staging (
  mutation_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  entry_json TEXT NOT NULL,
  PRIMARY KEY (mutation_id, session_id, resource_id)
);
CREATE TABLE IF NOT EXISTS session_resource_library_state (
  session_id TEXT PRIMARY KEY NOT NULL,
  format_version INTEGER NOT NULL,
  verified_revision INTEGER
);
`

const RESOURCE_PAGE_ROWS = 256
const RESOURCE_PAGE_RESPONSE_BUDGET = 384 * 1024
const STAGED_TEXT_SLICE = 4096
const STAGING_BATCH_STATEMENTS = 64

function* slices(value: string) {
  for (let offset = 0; offset < value.length; ) {
    let end = Math.min(value.length, offset + STAGED_TEXT_SLICE)
    if (end < value.length && value.charCodeAt(end - 1) >= 0xd800 && value.charCodeAt(end - 1) <= 0xdbff) end--
    yield value.slice(offset, end)
    offset = end
  }
}

/** Invisible staging rows; long values are appended in slices to respect bridge statement limits. */
export function* stageResourceStatements(
  mutationId: string,
  sessionId: string,
  entries: Iterable<SessionResourceEntry>
): Generator<SessionRowSqlStatement> {
  for (const entry of entries) {
    const json = JSON.stringify(entry)
    const inline = json.length <= STAGED_TEXT_SLICE && entry.id.length <= STAGED_TEXT_SLICE
    yield {
      sql: 'INSERT OR REPLACE INTO session_resources_staging(mutation_id,session_id,resource_id,entry_json) VALUES (?,?,?,?)',
      params: [mutationId, sessionId, entry.id, inline ? json : ''],
    }
    if (inline) continue
    for (const part of slices(json))
      yield {
        sql: 'UPDATE session_resources_staging SET entry_json=entry_json||? WHERE mutation_id=? AND session_id=? AND resource_id=?',
        params: [part, mutationId, sessionId, entry.id],
      }
  }
}

/** Publishes staged entries insert-if-absent; a verified library follows the row revision. */
export function publishResourceStatements(
  mutationId: string,
  sessionId: string,
  advance?: { from: number; to: number }
): SessionRowSqlStatement[] {
  const statements: SessionRowSqlStatement[] = [
    {
      sql: 'INSERT OR IGNORE INTO session_resources(session_id,resource_id,entry_json) SELECT session_id,resource_id,entry_json FROM session_resources_staging WHERE mutation_id=? AND session_id=?',
      params: [mutationId, sessionId],
    },
  ]
  if (advance)
    statements.push({
      sql: 'UPDATE session_resource_library_state SET verified_revision=? WHERE session_id=? AND verified_revision=? AND format_version=?',
      params: [advance.to, sessionId, advance.from, SESSION_RESOURCE_LIBRARY_FORMAT],
    })
  return statements
}

const REGISTERED_LOOKUP_IDS = 200

/** Entries not yet registered, so a repeated write (streaming, settle) stages nothing new. */
export async function unregisteredResources(
  database: SessionRowSqlDatabase,
  sessionId: string,
  entries: readonly SessionResourceEntry[]
): Promise<SessionResourceEntry[]> {
  if (entries.length === 0) return []
  const registered = new Set<string>()
  for (let offset = 0; offset < entries.length; offset += REGISTERED_LOOKUP_IDS) {
    const ids = entries.slice(offset, offset + REGISTERED_LOOKUP_IDS).map((entry) => entry.id)
    const rows = await database.query<{ resource_id: string }>(
      `SELECT resource_id FROM session_resources WHERE session_id = ? AND resource_id IN (${ids.map(() => '?').join(',')})`,
      [sessionId, ...ids]
    )
    for (const row of rows) registered.add(row.resource_id)
  }
  return entries.filter((entry) => !registered.has(entry.id))
}

export function resourceStagingCleanupStatement(mutationId: string): SessionRowSqlStatement {
  return { sql: 'DELETE FROM session_resources_staging WHERE mutation_id=?', params: [mutationId] }
}

/** Keeps registered entries; the next read verifies them against the replaced rows. */
export function invalidateResourceLibraryStatement(sessionId: string): SessionRowSqlStatement {
  return {
    sql: 'UPDATE session_resource_library_state SET verified_revision=NULL WHERE session_id=?',
    params: [sessionId],
  }
}

export function deleteResourceLibraryStatements(sessionId: string): SessionRowSqlStatement[] {
  return [
    { sql: 'DELETE FROM session_resources WHERE session_id=?', params: [sessionId] },
    { sql: 'DELETE FROM session_resource_library_state WHERE session_id=?', params: [sessionId] },
  ]
}

function boundedPageSql(): string {
  return `WITH page AS (
    SELECT resource_id, entry_json FROM session_resources
    WHERE session_id = ? AND resource_id > ? ORDER BY resource_id LIMIT ${RESOURCE_PAGE_ROWS}
  ), sized AS (
    SELECT resource_id, entry_json,
      ROW_NUMBER() OVER (ORDER BY resource_id) AS row_number,
      SUM(64 + 6 * length(CAST(resource_id AS BLOB)) + 6 * length(CAST(entry_json AS BLOB)))
        OVER (ORDER BY resource_id) AS response_bytes
    FROM page
  )
  SELECT resource_id, entry_json FROM sized
  WHERE response_bytes <= ${RESOURCE_PAGE_RESPONSE_BUDGET} OR row_number = 1
  ORDER BY resource_id`
}

const NATIVE_PAGE_SQL = `SELECT resource_id, entry_json FROM session_resources
  WHERE session_id = ? AND resource_id > ? ORDER BY resource_id LIMIT ${RESOURCE_PAGE_ROWS}`

export async function readSqlResourceLibrary(
  database: SessionRowSqlDatabase,
  sessionId: string,
  bounded: boolean
): Promise<SessionResourceLibraryRead | null> {
  // State first: entries are only ever added while a session exists.
  const [state] = await database.query<{ format_version: number; verified_revision: number | null }>(
    'SELECT format_version, verified_revision FROM session_resource_library_state WHERE session_id = ? LIMIT 1',
    [sessionId]
  )
  const entries: SessionResourceEntry[] = []
  const sql = bounded ? boundedPageSql() : NATIVE_PAGE_SQL
  let cursor = ''
  for (;;) {
    const page = await database.query<{ resource_id: string; entry_json: string }>(sql, [sessionId, cursor])
    for (const row of page) {
      try {
        const entry: unknown = JSON.parse(row.entry_json)
        if (isSessionResourceEntry(entry) && entry.id === row.resource_id) entries.push(entry)
      } catch {
        // A malformed row is ignored; the rows it came from still reference the resource.
      }
    }
    if (page.length === 0) break
    cursor = page[page.length - 1].resource_id
    if (!bounded && page.length < RESOURCE_PAGE_ROWS) break
  }
  if (!state && entries.length === 0) return null
  return {
    formatVersion: state ? Number(state.format_version) : null,
    verifiedRevision:
      state?.verified_revision === null || state?.verified_revision === undefined
        ? null
        : Number(state.verified_revision),
    entries,
  }
}

/** Stages entries invisibly, then publishes them and the verified marker under the revision guard. */
export async function commitSqlResourceLibrary(
  database: SessionRowSqlDatabase,
  commit: SessionResourceLibraryCommit,
  createId: () => string = uuid
): Promise<boolean> {
  const mutationId = createId()
  const cleanup = resourceStagingCleanupStatement(mutationId)
  try {
    let pending: SessionRowSqlStatement[] = []
    for (const statement of stageResourceStatements(mutationId, commit.sessionId, commit.entries)) {
      pending.push(statement)
      if (pending.length >= STAGING_BATCH_STATEMENTS) {
        await database.executeBatch(pending)
        pending = []
      }
    }
    if (pending.length) await database.executeBatch(pending)
    await database.executeBatch(
      [
        ...publishResourceStatements(mutationId, commit.sessionId),
        {
          sql: 'INSERT OR REPLACE INTO session_resource_library_state(session_id,format_version,verified_revision) VALUES (?,?,?)',
          params: [commit.sessionId, SESSION_RESOURCE_LIBRARY_FORMAT, commit.expectedRevision],
        },
        cleanup,
      ],
      { sessionId: commit.sessionId, mode: 'local-diff', expectedRevision: commit.expectedRevision }
    )
    return true
  } catch (error) {
    try {
      await database.executeBatch([cleanup])
    } catch {}
    if (error instanceof SessionRowConflictError) return false
    throw error
  }
}
