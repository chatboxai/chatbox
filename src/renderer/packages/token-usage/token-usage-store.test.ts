import type { TokenUsageEvent } from '@shared/models/token-usage-recording'
import { applyTokenUsageRecords, createEmptyTokenUsageLedger, toTokenUsageHourKey } from '@shared/token-usage/ledger'
import { readTokenUsageLedger, TOKEN_USAGE_STORAGE_KEY, tokenUsageStorageValues } from '@shared/token-usage/storage'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TokenUsageStore, type TokenUsageStoreOptions } from './token-usage-store'

const event: TokenUsageEvent = {
  providerId: 'openai',
  modelId: 'gpt-5.1',
  callType: 'chat',
  usage: { inputTokens: 100, outputTokens: 20 },
}

const now = new Date(2026, 11, 2, 10)
const hour = toTokenUsageHourKey(now)
const monthKey = `token-usage:${hour.slice(0, 7)}`

function createStore(values = new Map<string, unknown>(), overrides: Partial<TokenUsageStoreOptions> = {}) {
  const get = vi.fn(async (key: string) => {
    await Promise.resolve()
    return values.get(key) ?? null
  })
  const set = vi.fn(async (key: string, value: unknown) => {
    await Promise.resolve()
    values.set(key, structuredClone(value))
  })
  const store = new TokenUsageStore({
    get,
    set,
    getDevice: async () => ({ id: 'device-a', label: 'macOS' }),
    getProviderName: (providerId) => (providerId === 'openai' ? 'OpenAI' : undefined),
    now: () => now,
    flushDelayMs: 100,
    ...overrides,
  })
  return { store, values, get, set }
}

describe('TokenUsageStore', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('writes recorded requests in one batch under their UTC hour and notifies subscribers', async () => {
    const { store, set } = createStore()
    const listener = vi.fn()
    store.subscribe(listener)
    store.record(event)
    store.record(event)
    await vi.advanceTimersByTimeAsync(100)
    expect(set.mock.calls.map(([key]) => key)).toEqual([monthKey, TOKEN_USAGE_STORAGE_KEY])
    expect(listener).toHaveBeenCalledTimes(1)
    const ledger = await store.read()
    expect(ledger.providerNames).toEqual({ openai: 'OpenAI' })
    expect(ledger.devices['device-a'].hours[hour]).toEqual([
      expect.objectContaining({ requests: 2, inputTokens: 200, outputTokens: 40 }),
    ])
  })

  it('reads and rewrites only the month it records into', async () => {
    const older = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [
      {
        deviceId: 'device-a',
        deviceLabel: 'macOS',
        hour: '2026-01-10T08',
        providerId: 'openai',
        modelId: 'gpt-5.1',
        callType: 'chat',
        usage: { inputTokens: 1, outputTokens: 1 },
      },
    ])
    const { store, values, get, set } = createStore(tokenUsageStorageValues(older, []))
    store.record(event)
    await store.flush()
    expect(get.mock.calls.map(([key]) => key)).not.toContain('token-usage:2026-01')
    expect(set.mock.calls.map(([key]) => key)).toEqual([monthKey, TOKEN_USAGE_STORAGE_KEY])
    const stored = await readTokenUsageLedger(async (key) => values.get(key) ?? null)
    expect(Object.keys(stored.ledger.devices['device-a'].hours).sort()).toEqual(['2026-01-10T08', hour])
  })

  it('reads stored usage written by another writer, such as a backup restore', async () => {
    const { store, values } = createStore()
    store.record(event)
    await store.flush()
    const restored = await readTokenUsageLedger(async (key) => values.get(key) ?? null)
    restored.ledger.devices['device-b'] = { label: 'Android', hours: {} }
    for (const [key, value] of tokenUsageStorageValues(restored.ledger, restored.months)) values.set(key, value)
    store.record(event)
    await store.flush()
    const ledger = await store.read()
    expect(Object.keys(ledger.devices)).toEqual(['device-a', 'device-b'])
    expect(ledger.devices['device-a'].hours[hour][0].requests).toBe(2)
  })

  it('keeps requests whose write failed for the next write', async () => {
    const { store, set } = createStore()
    set.mockRejectedValueOnce(new Error('disk full'))
    store.record(event)
    await expect(store.flush()).rejects.toThrow('disk full')
    store.record(event)
    await store.flush()
    const ledger = await store.read()
    expect(ledger.devices['device-a'].hours[hour][0].requests).toBe(2)
  })

  it('shortens a provider name that is too long instead of losing the stored usage', async () => {
    const longName = 'n'.repeat(300)
    const { store } = createStore(new Map(), {
      getProviderName: (providerId) => (providerId === 'openai' ? 'OpenAI' : longName),
    })
    store.record(event)
    await store.flush()
    store.record({ ...event, providerId: 'custom-long' })
    await store.flush()
    const ledger = await store.read()
    expect(ledger.providerNames).toEqual({ openai: 'OpenAI', 'custom-long': longName.slice(0, 256) })
    expect(ledger.devices['device-a'].hours[hour].map((entry) => [entry.providerId, entry.requests])).toEqual([
      ['openai', 1],
      ['custom-long', 1],
    ])
  })

  it('keeps every request when two pages record at the same time', async () => {
    const values = new Map<string, unknown>()
    let lock = Promise.resolve()
    const exclusive = <T>(task: () => Promise<T>): Promise<T> => {
      const run = lock.then(task)
      lock = run.then(
        () => undefined,
        () => undefined
      )
      return run
    }
    const first = createStore(values, { exclusive }).store
    const second = createStore(values, { exclusive }).store
    first.record(event)
    second.record(event)
    await Promise.all([first.flush(), second.flush()])
    const ledger = await first.read()
    expect(ledger.devices['device-a'].hours[hour][0].requests).toBe(2)
  })

  it('counts a batch that spans two months once when the second month fails to save', async () => {
    const instants = [new Date(Date.UTC(2026, 10, 30, 23, 30)), new Date(Date.UTC(2026, 11, 1, 0, 30))]
    const { store, values, set } = createStore(new Map(), { now: () => instants.shift() ?? now })
    let decemberWrites = 0
    set.mockImplementation(async (key: string, value: unknown) => {
      if (key === 'token-usage:2026-12' && ++decemberWrites === 1) throw new Error('disk full')
      values.set(key, structuredClone(value))
    })
    store.record(event)
    store.record(event)
    await expect(store.flush()).rejects.toThrow('disk full')
    await store.flush()
    const ledger = await store.read()
    expect(ledger.devices['device-a'].hours).toEqual({
      '2026-11-30T23': [expect.objectContaining({ requests: 1 })],
      '2026-12-01T00': [expect.objectContaining({ requests: 1 })],
    })
  })

  it('counts requests once when only the index fails to save', async () => {
    const { store, values, set } = createStore()
    let indexWrites = 0
    set.mockImplementation(async (key: string, value: unknown) => {
      if (key === TOKEN_USAGE_STORAGE_KEY && ++indexWrites === 1) throw new Error('disk full')
      values.set(key, structuredClone(value))
    })
    store.record(event)
    await expect(store.flush()).rejects.toThrow('disk full')
    await store.flush()
    const ledger = await store.read()
    expect(ledger.providerNames).toEqual({ openai: 'OpenAI' })
    expect(ledger.devices['device-a'].hours[hour][0].requests).toBe(1)
  })
})
