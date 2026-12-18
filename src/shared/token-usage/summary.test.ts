import { afterEach, describe, expect, it } from 'vitest'
import {
  applyTokenUsageRecords,
  createEmptyTokenUsageLedger,
  type TokenUsageRecord,
  toTokenUsageHourKey,
} from './ledger'
import {
  ALL_TOKEN_USAGE_DEVICES,
  cacheHitRate,
  getTokenUsageBucketStarts,
  listTokenUsageDevices,
  listTokenUsageModels,
  OTHER_PROVIDERS_KEY,
  reportedRequests,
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
  it('builds hourly buckets for today and for the last 24 hours', () => {
    const today = getTokenUsageBucketStarts('today', now)
    expect(today).toHaveLength(24)
    expect(today[0]).toEqual(new Date(2026, 11, 2, 0))
    expect(today.at(-1)).toEqual(new Date(2026, 11, 2, 23))
    const hours = getTokenUsageBucketStarts('hours', now)
    expect(hours).toHaveLength(24)
    expect(hours[0]).toEqual(new Date(2026, 11, 1, 16))
    expect(hours.at(-1)).toEqual(new Date(2026, 11, 2, 15))
  })

  it('places usage in its local hour and leaves out older hours', () => {
    const ledger = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [
      record({ hour: at('2026-12-02', 15) }),
      record({ hour: at('2026-12-02', 3) }),
      record({ hour: at('2026-12-01', 20) }),
      record({ hour: at('2026-12-01', 10) }),
    ])
    const devices = listTokenUsageDevices(ledger, 'mac')
    const today = summarizeTokenUsage(ledger, { deviceId: 'mac', devices, granularity: 'today', now })
    expect(today.counts.requests).toBe(2)
    expect(today.buckets[15].totalTokens).toBe(110)
    expect(today.buckets[3].totalTokens).toBe(110)
    const hours = summarizeTokenUsage(ledger, { deviceId: 'mac', devices, granularity: 'hours', now })
    expect(hours.counts.requests).toBe(3)
    expect(hours.buckets[4].totalTokens).toBe(110)
    expect(hours.buckets.at(-1)?.totalTokens).toBe(110)
  })

  it('filters by provider and model and charts models of the chosen provider', () => {
    const ledger = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [
      record({}),
      record({ modelId: 'gpt-5-mini' }),
      record({ providerId: 'deepseek', modelId: 'deepseek-chat', usage: undefined }),
    ])
    const devices = listTokenUsageDevices(ledger, 'mac')
    expect(listTokenUsageModels(ledger, 'mac')).toEqual([
      { providerId: 'deepseek', modelIds: ['deepseek-chat'] },
      { providerId: 'openai', modelIds: ['gpt-5-mini', 'gpt-5.1'] },
    ])
    const provider = summarizeTokenUsage(ledger, {
      deviceId: 'mac',
      devices,
      granularity: 'day',
      now,
      filter: { providerId: 'openai' },
    })
    expect(provider.counts.requests).toBe(2)
    expect(provider.chartSegment).toBe('model')
    expect([...provider.chartKeys].sort()).toEqual(['gpt-5-mini', 'gpt-5.1'])
    const model = summarizeTokenUsage(ledger, {
      deviceId: 'mac',
      devices,
      granularity: 'day',
      now,
      filter: { providerId: 'openai', modelId: 'gpt-5-mini' },
    })
    expect(model.counts.requests).toBe(1)
    const all = summarizeTokenUsage(ledger, { deviceId: 'mac', devices, granularity: 'day', now })
    expect(all.chartSegment).toBe('provider')
    expect(reportedRequests(all.counts)).toBe(2)
    expect(all.counts.requests).toBe(3)
  })

  it('computes the cache hit rate only over requests that reported cache reads', () => {
    const ledger = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [
      record({ usage: { inputTokens: 1000, outputTokens: 10, cachedInputTokens: 600 } }),
      record({ usage: { inputTokens: 1000, outputTokens: 10, cachedInputTokens: 0 } }),
      record({ usage: { inputTokens: 5000, outputTokens: 10 } }),
    ])
    const summary = summarizeTokenUsage(ledger, {
      deviceId: 'mac',
      devices: listTokenUsageDevices(ledger, 'mac'),
      granularity: 'day',
      now,
    })
    expect(cacheHitRate(summary.counts)).toBeCloseTo(0.3)
    expect(cacheHitRate({ cachedInputTokens: 0, cacheReportedInputTokens: 0 })).toBeUndefined()
  })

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

  const HOUR = 60 * 60 * 1000
  const summarize = (
    ledger: ReturnType<typeof createEmptyTokenUsageLedger>,
    granularity: 'today' | 'hours' | 'day',
    viewedAt: Date
  ) =>
    summarizeTokenUsage(ledger, {
      deviceId: 'mac',
      devices: listTokenUsageDevices(ledger, 'mac'),
      granularity,
      now: viewedAt,
    })

  it('counts a request made just after local midnight in a half-hour offset zone as today', () => {
    process.env.TZ = 'Asia/Kolkata'
    const requestedAt = new Date(2026, 11, 5, 0, 10)
    const viewedAt = new Date(2026, 11, 5, 0, 20)
    const ledger = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [
      record({ hour: toTokenUsageHourKey(requestedAt) }),
    ])
    expect(toTokenUsageHourKey(requestedAt)).toBe('2026-12-04T18')

    const today = summarize(ledger, 'today', viewedAt)
    expect(today.counts.requests).toBe(1)
    expect(today.buckets.filter((bucket) => bucket.totalTokens > 0).map((bucket) => bucket.start)).toEqual([
      new Date(2026, 11, 4, 23, 30),
    ])

    const day = summarize(ledger, 'day', viewedAt)
    expect(day.buckets.at(-1)).toMatchObject({ start: new Date(2026, 11, 5), totalTokens: 110 })

    const activity = summarizeTokenUsageActivity(ledger, { deviceId: 'mac', now: viewedAt })
    const days = activity.weeks.flatMap((week) => week.days).filter((value) => value && value.requests > 0)
    expect(days.map((value) => value?.date)).toEqual([new Date(2026, 11, 5)])
  })

  it('assigns a UTC hour that straddles local midnight to the local day holding its midpoint', () => {
    process.env.TZ = 'Asia/Kathmandu'
    const ledger = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [record({ hour: '2026-12-04T18' })])
    const day = summarize(ledger, 'day', new Date(2026, 11, 5, 12))
    expect(day.buckets.filter((bucket) => bucket.totalTokens > 0).map((bucket) => bucket.start)).toEqual([
      new Date(2026, 11, 5),
    ])
  })

  it('keeps the last 24 hours as 24 consecutive real hours across a daylight saving change', () => {
    process.env.TZ = 'America/New_York'
    const viewedAt = new Date(Date.UTC(2026, 10, 1, 6, 30))
    const ledger = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [
      record({ hour: '2026-11-01T05', usage: { inputTokens: 100, outputTokens: 0 } }),
      record({ hour: '2026-11-01T06', usage: { inputTokens: 200, outputTokens: 0 } }),
    ])
    const hours = summarize(ledger, 'hours', viewedAt)
    expect(hours.buckets).toHaveLength(24)
    for (let index = 1; index < hours.buckets.length; index += 1) {
      expect(hours.buckets[index].start.getTime() - hours.buckets[index - 1].start.getTime()).toBe(HOUR)
    }
    expect(hours.buckets.at(-1)?.start).toEqual(new Date(Date.UTC(2026, 10, 1, 6)))
    expect(hours.buckets.slice(-2).map((bucket) => bucket.totalTokens)).toEqual([100, 200])
  })

  it('gives today one bucket per real hour on daylight saving change days', () => {
    process.env.TZ = 'America/New_York'
    const fallBack = getTokenUsageBucketStarts('today', new Date(2026, 10, 1, 12))
    expect(fallBack).toHaveLength(25)
    expect(fallBack[0]).toEqual(new Date(2026, 10, 1, 0))
    const springForward = getTokenUsageBucketStarts('today', new Date(2026, 2, 8, 12))
    expect(springForward).toHaveLength(23)
    for (const starts of [fallBack, springForward]) {
      for (let index = 1; index < starts.length; index += 1) {
        expect(starts[index].getTime() - starts[index - 1].getTime()).toBe(HOUR)
      }
    }

    const ledger = applyTokenUsageRecords(createEmptyTokenUsageLedger(), [
      record({ hour: '2026-11-01T05', usage: { inputTokens: 100, outputTokens: 0 } }),
      record({ hour: '2026-11-01T06', usage: { inputTokens: 200, outputTokens: 0 } }),
    ])
    const today = summarize(ledger, 'today', new Date(2026, 10, 1, 12))
    expect(today.buckets.filter((bucket) => bucket.totalTokens > 0).map((bucket) => bucket.totalTokens)).toEqual([
      100, 200,
    ])
  })
})
