/** Which sessions are compacting. Hosts share one instance between the service and their action guards. */
export class CompactionProgress {
  private readonly sessions = new Set<string>()
  private readonly listeners = new Set<() => void>()

  has(sessionId: string): boolean {
    return this.sessions.has(sessionId)
  }

  set(sessionId: string, inProgress: boolean): void {
    if (inProgress) this.sessions.add(sessionId)
    else this.sessions.delete(sessionId)
    for (const listener of this.listeners) listener()
  }

  /** Notifies `listener` whenever a session starts or finishes compacting. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
}
