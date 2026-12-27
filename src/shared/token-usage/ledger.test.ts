import { describe, expect, it } from 'vitest'
import {
  applyTokenUsageRecords,
  createEmptyTokenUsageLedger,
  mergeTokenUsageLedgers,
  parseTokenUsageHourKey,
  TokenUsageLedgerSchema,
  type TokenUsageRecord,
  tokenUsageMonthOfHour,
  toTokenUsageHourKey,
} from './ledger'

const base: TokenUsageRecord = {
  deviceId: 'device-a',
  deviceLabel: 'macOS',
  hour: '2026-12-02T09',
  providerId: 'openai',
  providerName: 'OpenAI',
  modelId: 'gpt-5.1',
  callType: 'chat',
  usage: { inputTokens: 100, outputTokens: 20, reasoningTokens: 5, cachedInputTokens: 40 },
}

describe('token usage ledger', () => {
  it('accumulates requests by device, hour, provider, model and call type', () => {
    const ledger = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [
      base,
      base,
      { ...base, callType: 'naming', usage: { inputTokens: 10, outputTokens: 2 } },
      { ...base, usage: undefined },
    ])
    expect(ledger.providerNames).toEqual({ openai: 'OpenAI' })
    expect(ledger.devices['device-a']).toEqual({
      label: 'macOS',
      hours: {
        '2026-12-02T09': [
          {
            providerId: 'openai',
            modelId: 'gpt-5.1',
            callType: 'chat',
            requests: 3,
            unreportedRequests: 1,
            inputTokens: 200,
            outputTokens: 40,
            reasoningTokens: 10,
            cachedInputTokens: 80,
            cacheWriteTokens: 0,
            cacheReportedInputTokens: 200,
          },
          {
            providerId: 'openai',
            modelId: 'gpt-5.1',
            callType: 'naming',
            requests: 1,
            unreportedRequests: 0,
            inputTokens: 10,
            outputTokens: 2,
            reasoningTokens: 0,
            cachedInputTokens: 0,
            cacheWriteTokens: 0,
            cacheReportedInputTokens: 0,
          },
        ],
      },
    })
  })

  it('counts cache writes and the input of requests that reported cache reads, including zero', () => {
    const ledger = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [
      { ...base, usage: { inputTokens: 1000, outputTokens: 10, cachedInputTokens: 0, cacheWriteTokens: 800 } },
      { ...base, usage: { inputTokens: 1000, outputTokens: 10, cachedInputTokens: 800 } },
      { ...base, usage: { inputTokens: 500, outputTokens: 10 } },
    ])
    expect(ledger.devices['device-a'].hours['2026-12-02T09'][0]).toMatchObject({
      inputTokens: 2500,
      cachedInputTokens: 800,
      cacheWriteTokens: 800,
      cacheReportedInputTokens: 2000,
    })
  })

  it('reads ledgers written before the cache fields existed', () => {
    const legacy = {
      version: 1,
      providerNames: {},
      devices: {
        'device-a': {
          label: 'macOS',
          hours: {
            '2026-12-02T09': [
              {
                providerId: 'openai',
                modelId: 'gpt-5.1',
                callType: 'chat',
                requests: 1,
                unreportedRequests: 0,
                inputTokens: 100,
                outputTokens: 10,
                reasoningTokens: 0,
                cachedInputTokens: 40,
              },
            ],
          },
        },
      },
    }
    const parsed = TokenUsageLedgerSchema.parse(legacy)
    expect(parsed.devices['device-a'].hours['2026-12-02T09'][0]).toMatchObject({
      cachedInputTokens: 40,
      cacheWriteTokens: 0,
      cacheReportedInputTokens: 0,
    })
    const next = applyTokenUsageRecords(parsed, [base])
    expect(next.devices['device-a'].hours['2026-12-02T09'][0]).toMatchObject({
      requests: 2,
      cacheReportedInputTokens: 100,
    })
  })

  it('does not change the ledger it is given', () => {
    const empty = createEmptyTokenUsageLedger()
    applyTokenUsageRecords(empty, [base])
    expect(empty).toEqual(createEmptyTokenUsageLedger())
  })

  it('merges a restored backup without double counting', () => {
    const backup = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [base])
    const local = applyTokenUsageRecords(backup, [base, { ...base, hour: '2026-12-02T10' }])
    const merged = mergeTokenUsageLedgers(local, backup)
    expect(merged).toEqual(local)
    expect(mergeTokenUsageLedgers(merged, backup)).toEqual(local)
  })

  it('adds the usage of other devices and keeps local provider names', () => {
    const local = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [base])
    const other = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [
      { ...base, deviceId: 'device-b', deviceLabel: 'Android', providerName: 'Renamed' },
      { ...base, deviceId: 'device-b', deviceLabel: 'Android', providerId: 'deepseek', providerName: 'DeepSeek' },
    ])
    const merged = mergeTokenUsageLedgers(local, other)
    expect(Object.keys(merged.devices)).toEqual(['device-a', 'device-b'])
    expect(merged.devices['device-b']).toEqual(other.devices['device-b'])
    expect(merged.providerNames).toEqual({ openai: 'OpenAI', deepseek: 'DeepSeek' })
  })

  it('keys usage by UTC hour whatever the local time zone is', () => {
    const instant = new Date(Date.UTC(2026, 0, 5, 23, 59))
    expect(toTokenUsageHourKey(instant)).toBe('2026-01-05T23')
    expect(parseTokenUsageHourKey('2026-01-05T23')).toEqual(new Date(Date.UTC(2026, 0, 5, 23)))
    expect(tokenUsageMonthOfHour('2026-01-05T23')).toBe('2026-01')
  })
})
