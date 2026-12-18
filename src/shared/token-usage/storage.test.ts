import { describe, expect, it } from 'vitest'
import { applyTokenUsageRecords, createEmptyTokenUsageLedger, type TokenUsageRecord } from './ledger'
import { readTokenUsageLedger, TOKEN_USAGE_STORAGE_KEY, tokenUsageStorageValues } from './storage'

const base: TokenUsageRecord = {
  deviceId: 'device-a',
  deviceLabel: 'macOS',
  hour: '2026-11-30T23',
  providerId: 'openai',
  providerName: 'OpenAI',
  modelId: 'gpt-5.1',
  callType: 'chat',
  usage: { inputTokens: 100, outputTokens: 20 },
}

function memory(values: Map<string, unknown> = new Map()) {
  return {
    values,
    get: async (key: string) => values.get(key) ?? null,
  }
}

describe('token usage storage', () => {
  it('keeps an index and one value per month', async () => {
    const ledger = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [
      base,
      { ...base, hour: '2026-12-01T00' },
      { ...base, deviceId: 'device-b', deviceLabel: 'Android', hour: '2026-12-02T08' },
    ])
    const values = tokenUsageStorageValues(ledger, [])
    expect([...values.keys()]).toEqual([TOKEN_USAGE_STORAGE_KEY, 'token-usage:2026-11', 'token-usage:2026-12'])
    expect(values.get(TOKEN_USAGE_STORAGE_KEY)).toEqual({
      version: 1,
      devices: { 'device-a': { label: 'macOS' }, 'device-b': { label: 'Android' } },
      providerNames: { openai: 'OpenAI' },
      months: ['2026-11', '2026-12'],
    })
    const stored = memory(values)
    expect(await readTokenUsageLedger(stored.get)).toEqual({
      ledger,
      months: ['2026-11', '2026-12'],
      eventIds: new Map(),
    })
  })

  it('reads only the requested months and keeps the other months listed when writing them back', async () => {
    const ledger = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [base, { ...base, hour: '2026-12-01T00' }])
    const stored = memory(tokenUsageStorageValues(ledger, []))
    const december = await readTokenUsageLedger(stored.get, ['2026-12'])
    expect(Object.keys(december.ledger.devices['device-a'].hours)).toEqual(['2026-12-01T00'])
    const values = tokenUsageStorageValues(december.ledger, december.months)
    expect([...values.keys()]).toEqual([TOKEN_USAGE_STORAGE_KEY, 'token-usage:2026-12'])
    expect(values.get(TOKEN_USAGE_STORAGE_KEY)).toMatchObject({ months: ['2026-11', '2026-12'] })
  })

  it('reads missing or invalid values as empty', async () => {
    expect(await readTokenUsageLedger(memory().get)).toEqual({
      ledger: createEmptyTokenUsageLedger(),
      months: [],
      eventIds: new Map(),
    })
    const invalid = memory(
      new Map<string, unknown>([
        [TOKEN_USAGE_STORAGE_KEY, { version: 1, devices: {}, providerNames: {}, months: ['2026-12'] }],
        ['token-usage:2026-12', { version: 2 }],
      ])
    )
    expect(await readTokenUsageLedger(invalid.get)).toEqual({
      ledger: createEmptyTokenUsageLedger(),
      months: ['2026-12'],
      eventIds: new Map(),
    })
  })

  it('keeps the stored months and devices when one provider name is invalid', async () => {
    const ledger = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [base])
    const values = tokenUsageStorageValues(ledger, [])
    values.set(TOKEN_USAGE_STORAGE_KEY, {
      ...(values.get(TOKEN_USAGE_STORAGE_KEY) as object),
      providerNames: { openai: 'OpenAI', custom: 'n'.repeat(300) },
    })
    const stored = await readTokenUsageLedger(memory(values).get)
    expect(stored.months).toEqual(['2026-11'])
    expect(stored.ledger.providerNames).toEqual({ openai: 'OpenAI' })
    expect(stored.ledger.devices).toEqual(ledger.devices)
  })
})
