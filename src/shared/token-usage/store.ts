import type { TokenUsageEvent, TokenUsageRecorder } from '../models/token-usage-recording'
import {
  applyTokenUsageRecords,
  type TokenUsageLedger,
  type TokenUsageRecord,
  tokenUsageMonthOfHour,
  toTokenUsageHourKey,
  toTokenUsageName,
} from './ledger'
import {
  readTokenUsageLedger,
  TOKEN_USAGE_STORAGE_KEY,
  tokenUsageMonthStorageKey,
  tokenUsageStorageValues,
} from './storage'

export interface TokenUsageDevice {
  id: string
  label: string
}

export interface TokenUsageStoreOptions {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  getDevice(): Promise<TokenUsageDevice>
  getProviderName(providerId: string): string | undefined
  exclusive?<T>(task: () => Promise<T>): Promise<T>
  now?: () => Date
  flushDelayMs?: number
}

export const TOKEN_USAGE_EVENT_ID_LIMIT = 5000

type PendingRecord = Omit<TokenUsageRecord, 'deviceId' | 'deviceLabel'> & { eventId?: string }

export interface TokenUsageEventSource {
  drain(): Promise<TokenUsageEvent[]>
  acknowledge(ids: string[]): Promise<void>
}

export async function receiveTokenUsage(store: TokenUsageStore, source: TokenUsageEventSource): Promise<void> {
  const events = await source.drain()
  if (events.length === 0) return
  for (const event of events) store.record(event)
  await store.flush()
  const ids = events.flatMap((event) => (event.id ? [event.id] : []))
  if (ids.length > 0) await source.acknowledge(ids)
}

export class TokenUsageStore implements TokenUsageRecorder {
  private pending: PendingRecord[] = []
  private unindexed: PendingRecord[] = []
  private tail: Promise<void> = Promise.resolve()
  private timer: ReturnType<typeof setTimeout> | undefined
  private readonly listeners = new Set<() => void>()

  constructor(private readonly options: TokenUsageStoreOptions) {}

  record(event: TokenUsageEvent): void {
    const now = event.time !== undefined ? new Date(event.time) : (this.options.now?.() ?? new Date())
    this.pending.push({
      hour: toTokenUsageHourKey(now),
      providerId: event.providerId,
      providerName: this.options.getProviderName(event.providerId),
      modelId: event.modelId,
      callType: event.callType,
      usage: event.usage,
      eventId: event.id,
    })
    if (this.timer !== undefined) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.flush().catch((error) => console.warn('Failed to save token usage', error))
    }, this.options.flushDelayMs ?? 500)
  }

  flush(): Promise<void> {
    const run = this.tail.then(() => this.write())
    this.tail = run.catch(() => undefined)
    return run
  }

  async read(): Promise<TokenUsageLedger> {
    await this.flush().catch((error) => console.warn('Failed to save token usage', error))
    const stored = await readTokenUsageLedger((key) => this.options.get(key))
    return stored.ledger
  }

  currentDevice(): Promise<TokenUsageDevice> {
    return this.options.getDevice()
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private async write(): Promise<void> {
    if (this.pending.length === 0 && this.unindexed.length === 0) return
    let remaining = this.pending
    this.pending = []
    try {
      await (this.options.exclusive ?? ((task) => task()))(async () => {
        const device = await this.options.getDevice()
        for (const month of new Set(remaining.map((record) => tokenUsageMonthOfHour(record.hour)))) {
          const batch = remaining.filter((record) => tokenUsageMonthOfHour(record.hour) === month)
          await this.writeMonth(month, batch, device)
          remaining = remaining.filter((record) => !batch.includes(record))
          this.unindexed.push(...batch)
        }
        if (this.unindexed.length > 0) {
          await this.writeIndex(this.unindexed, device)
          this.unindexed = []
        }
      })
    } catch (error) {
      this.pending = [...remaining, ...this.pending]
      throw error
    }
    for (const listener of this.listeners) listener()
  }

  private async writeMonth(month: string, batch: PendingRecord[], device: TokenUsageDevice): Promise<void> {
    const stored = await readTokenUsageLedger((key) => this.options.get(key), [month])
    const eventIds = stored.eventIds.get(month) ?? []
    const applied = new Set(eventIds)
    const records: TokenUsageRecord[] = []
    for (const { eventId, ...record } of batch) {
      if (eventId !== undefined) {
        if (applied.has(eventId)) continue
        applied.add(eventId)
        eventIds.push(eventId)
      }
      records.push({ ...record, deviceId: device.id, deviceLabel: device.label })
    }
    if (records.length === 0) return
    const key = tokenUsageMonthStorageKey(month)
    const values = tokenUsageStorageValues(
      applyTokenUsageRecords(stored.ledger, records),
      [],
      new Map([[month, eventIds.slice(-TOKEN_USAGE_EVENT_ID_LIMIT)]])
    )
    await this.options.set(key, values.get(key))
  }

  private async writeIndex(written: PendingRecord[], device: TokenUsageDevice): Promise<void> {
    const stored = await readTokenUsageLedger((key) => this.options.get(key), [])
    stored.ledger.devices[device.id] = { label: toTokenUsageName(device.label), hours: {} }
    for (const record of written) {
      if (record.providerName) stored.ledger.providerNames[record.providerId] = toTokenUsageName(record.providerName)
    }
    const months = [...stored.months, ...written.map((record) => tokenUsageMonthOfHour(record.hour))]
    await this.options.set(
      TOKEN_USAGE_STORAGE_KEY,
      tokenUsageStorageValues(stored.ledger, months).get(TOKEN_USAGE_STORAGE_KEY)
    )
  }
}
