import { SESSION_RESOURCE_LIBRARY_SCHEMA_SQL } from './session-resource-library-sql'
import type {
  SessionRowSqlBatchOptions,
  SessionRowSqlBindValue,
  SessionRowSqlDatabase,
  SessionRowSqlStatement,
} from './session-row-sql-encoding'

/** Test support: the SQL behavior of a build without the session resource library. */
export const LIBRARY_SQL = /session_resource/i

/** The old schema script: the same script without the library tables. */
export function withoutLibrarySchema(sql: string): string {
  const stripped = sql
    .replace(SESSION_RESOURCE_LIBRARY_SCHEMA_SQL, '')
    .replace(/CREATE TABLE IF NOT EXISTS session_resource\w*\s*\([^;]*\);?/g, '')
  if (LIBRARY_SQL.test(stripped)) throw new Error('An old build never runs library SQL')
  return stripped
}

/**
 * The SQL an old build runs: the same row statements without any library statement.
 * The library diff only adds statements (verified against origin/main), so dropping them is the old build.
 */
export class OldBuildSqlDatabase implements SessionRowSqlDatabase {
  constructor(private readonly inner: SessionRowSqlDatabase) {}

  execute(sql: string): Promise<void> {
    return this.inner.execute(withoutLibrarySchema(sql))
  }

  query<T>(sql: string, params?: SessionRowSqlBindValue[]): Promise<T[]> {
    // Only the new registration path asks which entries exist; the old build has no such query.
    if (LIBRARY_SQL.test(sql)) return Promise.resolve([])
    return this.inner.query<T>(sql, params)
  }

  executeBatch(statements: Iterable<SessionRowSqlStatement>, options?: SessionRowSqlBatchOptions): Promise<void> {
    return this.inner.executeBatch(
      [...statements].filter((statement) => !LIBRARY_SQL.test(statement.sql)),
      options
    )
  }
}

/**
 * The verified-marker write fails inside its transaction, as a crash or disk error would.
 * Entry writes still succeed, so a marker published apart from its entries would be detected.
 */
export async function setLibraryWriteFailure(database: SessionRowSqlDatabase, enabled: boolean) {
  if (enabled) {
    await database.execute(`
      CREATE TRIGGER IF NOT EXISTS compat_fail_state BEFORE INSERT ON session_resource_library_state
      BEGIN SELECT RAISE(ABORT, 'injected library write failure'); END;
      CREATE TRIGGER IF NOT EXISTS compat_fail_state_update BEFORE UPDATE ON session_resource_library_state
      BEGIN SELECT RAISE(ABORT, 'injected library write failure'); END;`)
    return
  }
  await database.execute(`
    DROP TRIGGER IF EXISTS compat_fail_state;
    DROP TRIGGER IF EXISTS compat_fail_state_update;`)
}
