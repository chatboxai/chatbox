import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, ipcMain } from 'electron'
import type { TokenUsageEvent, TokenUsageRecorder } from '../shared/models/token-usage-recording'

async function writeFileAtomic(file: string, data: string): Promise<void> {
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`
  try {
    await fs.promises.writeFile(temp, data, 'utf8')
    await fs.promises.rename(temp, file)
  } catch (error) {
    await fs.promises.rm(temp, { force: true })
    throw error
  }
}

export const TOKEN_USAGE_RECORDED_CHANNEL = 'token-usage:recorded'
export const TOKEN_USAGE_DRAIN_CHANNEL = 'token-usage:drain'
export const TOKEN_USAGE_ACKNOWLEDGE_CHANNEL = 'token-usage:acknowledge'
export const MAX_PENDING_TOKEN_USAGE_EVENTS = 5000

export interface PendingTokenUsageOptions {
  load(): Promise<unknown>
  save(events: TokenUsageEvent[]): Promise<void>
  notify(): void
  now?: () => number
  createId?: () => string
}

function isPendingEvent(value: unknown): value is TokenUsageEvent {
  if (!value || typeof value !== 'object') return false
  const event = value as Partial<TokenUsageEvent>
  return (
    typeof event.providerId === 'string' &&
    typeof event.modelId === 'string' &&
    typeof event.callType === 'string' &&
    typeof event.time === 'number' &&
    typeof event.id === 'string'
  )
}

export class PendingTokenUsage implements TokenUsageRecorder {
  private events: TokenUsageEvent[] | undefined
  private tail: Promise<unknown> = Promise.resolve()

  constructor(private readonly options: PendingTokenUsageOptions) {}

  record(event: TokenUsageEvent): void {
    const pending: TokenUsageEvent = {
      ...event,
      time: event.time ?? this.options.now?.() ?? Date.now(),
      id: (this.options.createId ?? randomUUID)(),
    }
    void this.serialize(async () => {
      const events = await this.loaded()
      events.push(pending)
      if (events.length > MAX_PENDING_TOKEN_USAGE_EVENTS)
        events.splice(0, events.length - MAX_PENDING_TOKEN_USAGE_EVENTS)
      await this.options.save(events)
    })
      .then(() => this.options.notify())
      .catch((error) => console.warn('Failed to queue token usage', error))
  }

  drain(): Promise<TokenUsageEvent[]> {
    return this.serialize(async () => [...(await this.loaded())])
  }

  acknowledge(ids: readonly string[]): Promise<void> {
    const acknowledged = new Set(ids)
    return this.serialize(async () => {
      const events = await this.loaded()
      const remaining = events.filter((event) => event.id === undefined || !acknowledged.has(event.id))
      if (remaining.length === events.length) return
      await this.options.save(remaining)
      this.events = remaining
    })
  }

  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = this.tail.then(task)
    this.tail = run.catch(() => undefined)
    return run
  }

  private async loaded(): Promise<TokenUsageEvent[]> {
    if (!this.events) {
      const stored = await this.options.load().catch(() => null)
      this.events = Array.isArray(stored) ? stored.filter(isPendingEvent) : []
    }
    return this.events
  }
}

let pending: PendingTokenUsage | undefined

function pendingFile(): string {
  return path.join(app.getPath('userData'), 'token-usage-pending.json')
}

export function getMainTokenUsage(): PendingTokenUsage {
  pending ??= new PendingTokenUsage({
    load: async () => JSON.parse(await fs.promises.readFile(pendingFile(), 'utf8')),
    save: (events) => writeFileAtomic(pendingFile(), JSON.stringify(events)),
    notify: () => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.webContents.isDestroyed()) window.webContents.send(TOKEN_USAGE_RECORDED_CHANNEL)
      }
    },
  })
  return pending
}

export function registerTokenUsageHandlers(): void {
  ipcMain.handle(TOKEN_USAGE_DRAIN_CHANNEL, () => getMainTokenUsage().drain())
  ipcMain.handle(TOKEN_USAGE_ACKNOWLEDGE_CHANNEL, (_event, ids: unknown) =>
    getMainTokenUsage().acknowledge(Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [])
  )
}
