import type { SessionRecordV2, ThreadRow } from '../session/session-tree/types'
import type { SessionRowSqlDatabase } from './session-row-sql-encoding'

interface SessionEntry {
  revision: number
  json?: string
  threads: Map<string, ThreadRow>
}

export class SqlCommitRecordCache {
  private readonly sessions = new Map<string, SessionEntry>()
  private operations = 0

  constructor(private readonly maximumSessions = 32) {}

  read(sessionId: string, revision: number): SessionRecordV2 | null {
    const json = this.entry(sessionId, revision)?.json
    return json === undefined ? null : (JSON.parse(json) as SessionRecordV2)
  }

  remember(sessionId: string, revision: number, json: string): void {
    this.revisionEntry(sessionId, revision).json = json
  }

  readThread(sessionId: string, threadId: string, revision: number): ThreadRow | null {
    const thread = this.entry(sessionId, revision)?.threads.get(threadId)
    return thread ? structuredClone(thread) : null
  }

  threadRoot(sessionId: string, threadId: string, revision: number): { rootMessageId: string | null } | null {
    const thread = this.entry(sessionId, revision)?.threads.get(threadId)
    return thread ? { rootMessageId: thread.rootMessageId } : null
  }

  rememberThread(sessionId: string, revision: number, thread: ThreadRow): void {
    this.revisionEntry(sessionId, revision).threads.set(thread.threadId, structuredClone(thread))
  }

  get databaseOperations(): number {
    return this.operations
  }

  observeDatabase(database: SessionRowSqlDatabase): SessionRowSqlDatabase {
    return {
      get maxStatementBytes() {
        return database.maxStatementBytes
      },
      execute: (sql) => {
        this.operations++
        return database.execute(sql)
      },
      query: (sql, params) => {
        this.operations++
        return database.query(sql, params)
      },
      executeBatch: (statements, options) => {
        this.operations++
        return database.executeBatch(statements, options)
      },
    }
  }

  invalidate(sessionId: string): void {
    this.sessions.delete(sessionId)
  }

  private entry(sessionId: string, revision: number): SessionEntry | null {
    const entry = this.sessions.get(sessionId)
    return entry?.revision === revision ? entry : null
  }

  private revisionEntry(sessionId: string, revision: number): SessionEntry {
    const current = this.sessions.get(sessionId)
    if (current && current.revision > revision) return { revision, threads: new Map() }
    const entry = current?.revision === revision ? current : { revision, threads: new Map() }
    this.sessions.delete(sessionId)
    this.sessions.set(sessionId, entry)
    while (this.sessions.size > this.maximumSessions) this.sessions.delete(this.sessions.keys().next().value!)
    return entry
  }
}
