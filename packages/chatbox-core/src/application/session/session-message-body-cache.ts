import type { Message } from '../../types'

interface SessionBodies {
  revision: number
  messages: Map<string, Message>
}

export class SessionMessageBodyCache {
  private readonly sessions = new Map<string, SessionBodies>()

  constructor(
    private readonly maximumMessages = 4000,
    private readonly maximumSessions = 4
  ) {}

  read(
    sessionId: string,
    revision: number,
    ids: readonly string[]
  ): { found: Map<string, Message>; missing: string[] } {
    const session = this.sessions.get(sessionId)
    const found = new Map<string, Message>()
    const missing: string[] = []
    for (const id of ids) {
      const message = session?.revision === revision ? session.messages.get(id) : undefined
      if (message) found.set(id, structuredClone(message))
      else missing.push(id)
    }
    if (session?.revision === revision) this.touch(sessionId, session)
    return { found, missing }
  }

  remember(sessionId: string, revision: number, messages: readonly Message[]): void {
    let session = this.sessions.get(sessionId)
    if (session && session.revision > revision) return
    if (session?.revision !== revision) session = { revision, messages: new Map() }
    for (const message of messages) {
      if (session.messages.size >= this.maximumMessages) break
      session.messages.set(message.id, structuredClone(message))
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
    for (const id of changedIds) session.messages.delete(id)
    session.revision = to
  }

  private touch(sessionId: string, session: SessionBodies): void {
    this.sessions.delete(sessionId)
    this.sessions.set(sessionId, session)
    while (this.sessions.size > this.maximumSessions) this.sessions.delete(this.sessions.keys().next().value!)
  }
}
