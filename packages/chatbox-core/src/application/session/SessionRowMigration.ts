import type { SessionRecordStorePort } from '../../ports/session-record-store'
import { SessionRowConflictError, type SessionRowCommit, type SessionRowStorePort } from '../../ports/session-row-store'
import { verifySessionTreeRoundTrip } from '../../session/session-tree/verify'
import { convertLegacyTreeToRowFormat, legacyActiveThreadId } from './compatibility/row-format'
import { migrateSession } from './compatibility/session-load'
import { SessionRowWriteQueue } from './SessionRowWriteQueue'
import type { SessionHeader } from '../../types'

type MigrationRows = Pick<SessionRowStorePort, 'getRevision' | 'writeRows'> & {
  readCommit(sessionId: string): Promise<SessionRowCommit | null>
}

export class SessionMigrationError extends Error {
  readonly name = 'SessionMigrationError'

  constructor(
    readonly sessionId: string,
    readonly stage: 'source' | 'validation' | 'publication',
    readonly cause: unknown
  ) {
    super(`Session ${sessionId} migration failed during ${stage}`, { cause })
  }
}

function nextRevision(sessionId: string, previous: number | null): number {
  if (previous === null) return 1
  if (!Number.isSafeInteger(previous) || previous < 1 || previous >= Number.MAX_SAFE_INTEGER) {
    throw new SessionMigrationError(sessionId, 'source', new Error('Invalid row revision'))
  }
  return previous + 1
}

/**
 * Converts historical input once, before the session is exposed to row business operations.
 * The whole-session source record stays byte-identical: older app versions still read it.
 */
export class SessionRowMigration {
  constructor(
    private readonly records: SessionRecordStorePort,
    private readonly rows: MigrationRows,
    private readonly writes: SessionRowWriteQueue,
    private readonly now: () => number = Date.now
  ) {}

  /** Callers waiting on a session that want to know when any caller converts its historical record. */
  private readonly migrationObservers = new Map<string, Set<() => void>>()
  private readonly converting = new Set<string>()

  /**
   * `onMigrating` is called when this call, or a concurrent one for the same session, converts a
   * historical record, so whichever caller wins the write queue the others can show it.
   */
  async ensureRows(
    sessionId: string,
    upgradeSettings?: SessionHeader['settings'],
    onMigrating?: () => void
  ): Promise<SessionRowCommit | null> {
    const published = await this.rows.readCommit(sessionId)
    if (published) return this.requirePublishedFormat(sessionId, published)
    if (!onMigrating) return this.writes.run(sessionId, () => this.migrate(sessionId, upgradeSettings))
    if (this.converting.has(sessionId)) onMigrating()
    let observers = this.migrationObservers.get(sessionId)
    if (!observers) {
      observers = new Set()
      this.migrationObservers.set(sessionId, observers)
    }
    observers.add(onMigrating)
    try {
      return await this.writes.run(sessionId, () => this.migrate(sessionId, upgradeSettings))
    } finally {
      observers.delete(onMigrating)
      if (!observers.size && this.migrationObservers.get(sessionId) === observers)
        this.migrationObservers.delete(sessionId)
    }
  }

  private requirePublishedFormat(sessionId: string, committed: SessionRowCommit): SessionRowCommit {
    if (committed.record.rowAuthority !== 1)
      throw new SessionMigrationError(sessionId, 'source', new Error('Unsupported row publication version'))
    if (committed.record.rowFormatVersion !== 3)
      throw new SessionMigrationError(sessionId, 'source', new Error('Unsupported row format version'))
    return committed
  }

  private async migrate(
    sessionId: string,
    upgradeSettings?: SessionHeader['settings']
  ): Promise<SessionRowCommit | null> {
    const committed = await this.rows.readCommit(sessionId)
    if (committed) return this.requirePublishedFormat(sessionId, committed)

    const expectedRevision = await this.rows.getRevision(sessionId)
    const source = await this.records.getRecord(sessionId)
    if (!source) return null
    if (source.id !== sessionId) {
      throw new SessionMigrationError(sessionId, 'source', new Error('Record identity does not match'))
    }
    this.converting.add(sessionId)
    for (const observer of this.migrationObservers.get(sessionId) ?? []) observer()
    try {
      return await this.convert(sessionId, source, expectedRevision, upgradeSettings)
    } finally {
      this.converting.delete(sessionId)
    }
  }

  private async convert(
    sessionId: string,
    source: NonNullable<Awaited<ReturnType<SessionRecordStorePort['getRecord']>>>,
    expectedRevision: Awaited<ReturnType<MigrationRows['getRevision']>>,
    upgradeSettings?: SessionHeader['settings']
  ): Promise<SessionRowCommit | null> {
    let verified: ReturnType<typeof verifySessionTreeRoundTrip>
    try {
      const input = upgradeSettings ? { ...source, settings: upgradeSettings } : source
      verified = verifySessionTreeRoundTrip(migrateSession(input), {
        activeThreadId: legacyActiveThreadId(source),
        now: this.now(),
      })
    } catch (error) {
      throw new SessionMigrationError(sessionId, 'validation', error)
    }
    if (!verified.ok) throw new SessionMigrationError(sessionId, 'validation', new Error(verified.reason))

    const converted = convertLegacyTreeToRowFormat(verified.tree, verified.session.messageForksHash)
    const candidate = {
      record: converted.session,
      revision: nextRevision(sessionId, expectedRevision),
      rows: { sessionId, threads: converted.threads, messages: converted.messages },
    }
    try {
      await this.rows.writeRows(candidate, expectedRevision)
    } catch (error) {
      return this.recoverPublication(sessionId, error)
    }
    return { record: candidate.record, revision: candidate.revision }
  }

  private async recoverPublication(sessionId: string, error: unknown): Promise<SessionRowCommit> {
    const current = await this.rows.readCommit(sessionId)
    // The atomic write may have completed before its acknowledgement failed, or another opener may have won CAS.
    if (current?.record.rowAuthority === 1 && current.record.rowFormatVersion === 3) return current
    if (error instanceof SessionRowConflictError) throw error
    throw new SessionMigrationError(sessionId, 'publication', error)
  }
}
