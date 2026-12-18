import {
  applyTokenUsageRecords,
  createEmptyTokenUsageLedger,
  type TokenUsageRecord,
  toTokenUsageHourKey,
} from '@shared/token-usage/ledger'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ALL_TOKEN_USAGE_DEVICES,
  getTokenUsageBucketStarts,
  listTokenUsageDevices,
  OTHER_PROVIDERS_KEY,
  summarizeTokenUsage,
  summarizeTokenUsageActivity,
  TOKEN_USAGE_ACTIVITY_WEEKS,
  TOKEN_USAGE_DAY_BUCKETS,
  TOKEN_USAGE_WEEK_BUCKETS,
} from './summary'

const now = new Date(2026, 11, 2, 15)

function at(day: string, hour = 12): string {
  const [year, month, date] = day.split('-').map(Number)
  return toTokenUsageHourKey(new Date(year, month - 1, date, hour))
}

function record(overrides: Partial<TokenUsageRecord>): TokenUsageRecord {
  return {
    deviceId: 'mac',
    deviceLabel: 'macOS',
    hour: at('2026-12-02'),
    providerId: 'openai',
    modelId: 'gpt-5.1',
    callType: 'chat',
    usage: { inputTokens: 100, outputTokens: 10 },
    ...overrides,
  }
}

describe('token usage summary', () => {
  it('builds day buckets ending today and week buckets starting on Monday', () => {
    const days = getTokenUsageBucketStarts('day', now)
    expect(days).toHaveLength(TOKEN_USAGE_DAY_BUCKETS)
    expect(days.at(-1)).toEqual(new Date(2026, 11, 2))
    const weeks = getTokenUsageBucketStarts('week', now)
    expect(weeks).toHaveLength(TOKEN_USAGE_WEEK_BUCKETS)
    expect(weeks.at(-1)).toEqual(new Date(2026, 10, 30))
    expect(weeks.every((week) => week.getDay() === 1)).toBe(true)
  })

  it('sums one device inside the period and leaves out older days', () => {
    const ledger = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [
      record({}),
      record({ hour: at('2026-12-01'), modelId: 'gpt-5-mini', callType: 'naming' }),
      record({ hour: at('2026-11-01') }),
      record({ deviceId: 'phone', deviceLabel: 'Android' }),
    ])
    const devices = listTokenUsageDevices(ledger, 'mac')
    const summary = summarizeTokenUsage(ledger, { deviceId: 'mac', devices, granularity: 'day', now })
    expect(summary.counts).toMatchObject({ requests: 2, inputTokens: 200, outputTokens: 20 })
    expect(summary.providers).toHaveLength(1)
    expect(summary.providers[0].models.map((model) => model.modelId)).toEqual(['gpt-5.1', 'gpt-5-mini'])
    expect(summary.callTypes.map((entry) => entry.callType)).toEqual(['chat', 'naming'])
    expect(summary.buckets.at(-1)?.totalTokens).toBe(110)
    expect(summary.buckets.at(-2)?.totalTokens).toBe(110)
  })

  it('combines all devices and groups weeks', () => {
    const ledger = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [
      record({ hour: at('2026-11-30') }),
      record({ hour: at('2026-12-02'), deviceId: 'phone', deviceLabel: 'Android' }),
    ])
    const devices = listTokenUsageDevices(ledger, 'mac')
    const summary = summarizeTokenUsage(ledger, {
      deviceId: ALL_TOKEN_USAGE_DEVICES,
      devices,
      granularity: 'week',
      now,
    })
    expect(summary.buckets.at(-1)?.totalTokens).toBe(220)
    expect(summary.devices.map((entry) => [entry.device.id, entry.counts.requests])).toEqual([
      ['mac', 1],
      ['phone', 1],
    ])
  })

  it('charts the largest providers and groups the rest', () => {
    const providers = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    const ledger = applyTokenUsageRecords(
      createEmptyTokenUsageLedger(),
      providers.map((providerId, index) =>
        record({ providerId, usage: { inputTokens: 1000 - index * 100, outputTokens: 0 } })
      )
    )
    const summary = summarizeTokenUsage(ledger, {
      deviceId: 'mac',
      devices: listTokenUsageDevices(ledger, 'mac'),
      granularity: 'day',
      now,
    })
    expect(summary.chartKeys).toEqual(['a', 'b', 'c', 'd', 'e', OTHER_PROVIDERS_KEY])
    expect(summary.buckets.at(-1)?.segments.at(-1)).toEqual({ key: OTHER_PROVIDERS_KEY, totalTokens: 900 })
  })

  it('lists this device first and tells devices with the same name apart', () => {
    const ledger = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [
      record({ deviceId: 'other-mac' }),
      record({ deviceId: 'mac' }),
    ])
    expect(listTokenUsageDevices(ledger, 'mac')).toEqual([
      { id: 'mac', label: 'macOS', isCurrent: true },
      { id: 'other-mac', label: 'macOS · othe', isCurrent: false },
    ])
    expect(listTokenUsageDevices(createEmptyTokenUsageLedger(), 'mac')).toEqual([
      { id: 'mac', label: '', isCurrent: true },
    ])
  })
})

describe('token usage activity', () => {
  it('covers 53 Monday weeks up to today and leaves future days empty', () => {
    const activity = summarizeTokenUsageActivity(createEmptyTokenUsageLedger(), { deviceId: 'mac', now })
    expect(activity.weeks).toHaveLength(TOKEN_USAGE_ACTIVITY_WEEKS)
    expect(activity.weeks.every((week) => week.start.getDay() === 1)).toBe(true)
    const lastWeek = activity.weeks.at(-1)
    expect(lastWeek?.start).toEqual(new Date(2026, 10, 30))
    expect(lastWeek?.days.map((day) => day !== null)).toEqual([true, true, true, false, false, false, false])
    expect(activity).toMatchObject({ totalTokens: 0, activeDays: 0 })
  })

  it('shades days by quartile and marks days without usage data as active', () => {
    const ledger = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [
      record({ hour: at('2026-11-25'), usage: { inputTokens: 10, outputTokens: 0 } }),
      record({ hour: at('2026-11-26'), usage: { inputTokens: 100, outputTokens: 0 } }),
      record({ hour: at('2026-11-27'), usage: { inputTokens: 1000, outputTokens: 0 } }),
      record({ hour: at('2026-11-28'), usage: { inputTokens: 10000, outputTokens: 0 } }),
      record({ hour: at('2026-11-29'), usage: undefined }),
      record({ hour: at('2026-12-01'), deviceId: 'phone', deviceLabel: 'Android' }),
      record({ hour: at('2025-01-01') }),
    ])
    const activity = summarizeTokenUsageActivity(ledger, { deviceId: 'mac', now })
    const levels = new Map(
      activity.weeks
        .flatMap((week) => week.days)
        .filter((day) => day !== null && day.requests > 0)
        .map((day) => [day?.date.getDate(), day?.level])
    )
    expect(levels).toEqual(
      new Map([
        [25, 1],
        [26, 2],
        [27, 3],
        [28, 4],
        [29, 1],
      ])
    )
    expect(activity).toMatchObject({ totalTokens: 11110, activeDays: 5 })
    const all = summarizeTokenUsageActivity(ledger, { deviceId: ALL_TOKEN_USAGE_DEVICES, now })
    expect(all.activeDays).toBe(6)
  })
})

describe('token usage time zones', () => {
  const originalTimeZone = process.env.TZ
  afterEach(() => {
    process.env.TZ = originalTimeZone
  })

  it('places each hour on the local day of the time zone it is viewed in', () => {
    const ledger = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [
      record({ hour: '2026-12-01T20', usage: { inputTokens: 100, outputTokens: 0 } }),
    ])
    const dayOfUsage = (timeZone: string) => {
      process.env.TZ = timeZone
      const viewedAt = new Date(Date.UTC(2026, 11, 2, 12))
      const summary = summarizeTokenUsage(ledger, {
        deviceId: 'mac',
        devices: listTokenUsageDevices(ledger, 'mac'),
        granularity: 'day',
        now: viewedAt,
      })
      const bucket = summary.buckets.find((candidate) => candidate.totalTokens > 0)
      return bucket && [bucket.start.getMonth() + 1, bucket.start.getDate()]
    }
    expect(dayOfUsage('UTC')).toEqual([12, 1])
    expect(dayOfUsage('Asia/Shanghai')).toEqual([12, 2])
    expect(dayOfUsage('America/New_York')).toEqual([12, 1])
    expect(dayOfUsage('Pacific/Kiritimati')).toEqual([12, 2])
  })
})
