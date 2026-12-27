import type { SessionTokenCacheEntry } from '../../ports/session-token-cache'

interface SessionEntries {
  revision: number
  size: number
  byCacheKey: Map<string, Map<string, SessionTokenCacheEntry>>
}

const copy = (entry: SessionTokenCacheEntry): SessionTokenCacheEntry => ({
  ...entry,
  ...(entry.value ? { value: { ...entry.value } } : {}),
})

export class SessionTokenEntryCache {
  private readonly sessions = new Map<string, SessionEntries>()

  constructor(
    private readonly maximumEntries = 20_000,
    private readonly maximumSessions = 4
  ) {}

  read(
    sessionId: string,
    revision: number,
    cacheKey: string,
    ids: readonly string[]
  ): { found: Map<string, SessionTokenCacheEntry>; missing: string[] } {
    const session = this.sessions.get(sessionId)
    const entries = session?.revision === revision ? session.byCacheKey.get(cacheKey) : undefined
    const found = new Map<string, SessionTokenCacheEntry>()
    const missing: string[] = []
    for (const id of ids) {
      const entry = entries?.get(id)
      if (entry) found.set(id, copy(entry))
      else missing.push(id)
    }
    if (session?.revision === revision) this.touch(sessionId, session)
    return { found, missing }
  }

  remember(sessionId: string, revision: number, cacheKey: string, entries: readonly SessionTokenCacheEntry[]): void {
    let session = this.sessions.get(sessionId)
    if (session && session.revision > revision) return
    if (session?.revision !== revision) session = { revision, size: 0, byCacheKey: new Map() }
    let known = session.byCacheKey.get(cacheKey)
    if (!known) {
      known = new Map()
      session.byCacheKey.set(cacheKey, known)
    }
    for (const entry of entries) {
      if (!entry.value) continue
      if (!known.has(entry.messageId)) {
        if (session.size >= this.maximumEntries) break
        session.size++
      }
      known.set(entry.messageId, copy(entry))
    }
    this.touch(sessionId, session)
  }

  committed(sessionId: string, from: number, to: number, changedIds: Iterable<string>): void {
    const session = this.sessions.get(sessionId)
    if (!session) return
    if (session.revision !== from) {
      this.sessions.delete(sessionId)
      return
    }
    for (const id of changedIds)
      for (const entries of session.byCacheKey.values()) if (entries.delete(id)) session.size--
    session.revision = to
  }

  private touch(sessionId: string, session: SessionEntries): void {
    this.sessions.delete(sessionId)
    this.sessions.set(sessionId, session)
    while (this.sessions.size > this.maximumSessions) this.sessions.delete(this.sessions.keys().next().value!)
  }
}
