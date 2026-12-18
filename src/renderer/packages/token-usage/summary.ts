import {
  parseTokenUsageHourKey,
  TOKEN_USAGE_COUNT_FIELDS,
  type TokenUsageCounts,
  type TokenUsageLedger,
  toTokenUsageHourKey,
} from '@shared/token-usage/ledger'

export type TokenUsageGranularity = 'day' | 'week'
export const ALL_TOKEN_USAGE_DEVICES = 'all'

export const TOKEN_USAGE_DAY_BUCKETS = 14
export const TOKEN_USAGE_WEEK_BUCKETS = 12
export const TOKEN_USAGE_CHART_PROVIDERS = 5

export interface TokenUsageDeviceOption {
  id: string
  label: string
  isCurrent: boolean
}

export interface TokenUsageChartBucket {
  start: Date
  totalTokens: number
  segments: { key: string; totalTokens: number }[]
}

export interface TokenUsageModelSummary {
  providerId: string
  modelId: string
  counts: TokenUsageCounts
}

export interface TokenUsageProviderSummary {
  providerId: string
  counts: TokenUsageCounts
  models: TokenUsageModelSummary[]
}

export interface TokenUsageSummary {
  counts: TokenUsageCounts
  buckets: TokenUsageChartBucket[]
  chartKeys: string[]
  providers: TokenUsageProviderSummary[]
  callTypes: { callType: string; counts: TokenUsageCounts }[]
  devices: { device: TokenUsageDeviceOption; counts: TokenUsageCounts }[]
}

export const OTHER_PROVIDERS_KEY = '__other__'

export function emptyTokenUsageCounts(): TokenUsageCounts {
  return {
    requests: 0,
    unreportedRequests: 0,
    inputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cachedInputTokens: 0,
  }
}

export function totalTokens(counts: Pick<TokenUsageCounts, 'inputTokens' | 'outputTokens'>): number {
  return counts.inputTokens + counts.outputTokens
}

function add(target: TokenUsageCounts, entry: TokenUsageCounts): void {
  for (const field of TOKEN_USAGE_COUNT_FIELDS) target[field] += entry[field]
}

function counted<K>(map: Map<K, TokenUsageCounts>, key: K): TokenUsageCounts {
  let counts = map.get(key)
  if (!counts) {
    counts = emptyTokenUsageCounts()
    map.set(key, counts)
  }
  return counts
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate())
}

function startOfWeek(date: Date): Date {
  const day = startOfDay(date)
  const offset = (day.getDay() + 6) % 7
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() - offset)
}

function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function localDayOfHour(hour: string): Date {
  return startOfDay(parseTokenUsageHourKey(hour))
}

export function getTokenUsageBucketStarts(granularity: TokenUsageGranularity, now: Date): Date[] {
  if (granularity === 'day') {
    const today = startOfDay(now)
    return Array.from(
      { length: TOKEN_USAGE_DAY_BUCKETS },
      (_, index) =>
        new Date(today.getFullYear(), today.getMonth(), today.getDate() - (TOKEN_USAGE_DAY_BUCKETS - 1 - index))
    )
  }
  const week = startOfWeek(now)
  return Array.from(
    { length: TOKEN_USAGE_WEEK_BUCKETS },
    (_, index) =>
      new Date(week.getFullYear(), week.getMonth(), week.getDate() - 7 * (TOKEN_USAGE_WEEK_BUCKETS - 1 - index))
  )
}

export function listTokenUsageDevices(ledger: TokenUsageLedger, currentDeviceId: string): TokenUsageDeviceOption[] {
  const ids = new Set([currentDeviceId, ...Object.keys(ledger.devices)])
  const devices = [...ids].map((id) => ({
    id,
    label: ledger.devices[id]?.label ?? '',
    isCurrent: id === currentDeviceId,
  }))
  const labelCounts = new Map<string, number>()
  for (const device of devices) labelCounts.set(device.label, (labelCounts.get(device.label) ?? 0) + 1)
  return devices
    .map((device) =>
      (labelCounts.get(device.label) ?? 0) > 1 && !device.isCurrent
        ? { ...device, label: `${device.label} · ${device.id.slice(0, 4)}` }
        : device
    )
    .sort((left, right) => Number(right.isCurrent) - Number(left.isCurrent))
}

export function summarizeTokenUsage(
  ledger: TokenUsageLedger,
  options: {
    deviceId: string
    devices: TokenUsageDeviceOption[]
    granularity: TokenUsageGranularity
    now: Date
  }
): TokenUsageSummary {
  const starts = getTokenUsageBucketStarts(options.granularity, options.now)
  const rangeStart = toTokenUsageHourKey(starts[0])
  const bucketOf = (hour: string) => {
    const date = localDayOfHour(hour)
    const start = options.granularity === 'day' ? date : startOfWeek(date)
    return starts.findIndex((candidate) => candidate.getTime() === start.getTime())
  }

  const counts = emptyTokenUsageCounts()
  const providerCounts = new Map<string, TokenUsageCounts>()
  const modelCounts = new Map<string, Map<string, TokenUsageCounts>>()
  const callTypeCounts = new Map<string, TokenUsageCounts>()
  const deviceCounts = new Map<string, TokenUsageCounts>()
  const bucketProviders = starts.map(() => new Map<string, number>())

  for (const [deviceId, device] of Object.entries(ledger.devices)) {
    if (options.deviceId !== ALL_TOKEN_USAGE_DEVICES && deviceId !== options.deviceId) continue
    for (const [hour, entries] of Object.entries(device.hours)) {
      if (hour < rangeStart) continue
      const bucket = bucketOf(hour)
      if (bucket < 0) continue
      for (const entry of entries) {
        add(counts, entry)
        add(counted(providerCounts, entry.providerId), entry)
        let models = modelCounts.get(entry.providerId)
        if (!models) {
          models = new Map()
          modelCounts.set(entry.providerId, models)
        }
        add(counted(models, entry.modelId), entry)
        add(counted(callTypeCounts, entry.callType), entry)
        add(counted(deviceCounts, deviceId), entry)
        const providers = bucketProviders[bucket]
        providers.set(entry.providerId, (providers.get(entry.providerId) ?? 0) + totalTokens(entry))
      }
    }
  }

  const byUsage = <T extends { counts: TokenUsageCounts }>(left: T, right: T) =>
    totalTokens(right.counts) - totalTokens(left.counts) || right.counts.requests - left.counts.requests

  const providers = [...providerCounts]
    .map(([providerId, providerTotals]) => ({
      providerId,
      counts: providerTotals,
      models: [...(modelCounts.get(providerId) ?? [])]
        .map(([modelId, modelTotals]) => ({ providerId, modelId, counts: modelTotals }))
        .sort(byUsage),
    }))
    .sort(byUsage)

  const charted = providers
    .filter((provider) => totalTokens(provider.counts) > 0)
    .slice(0, TOKEN_USAGE_CHART_PROVIDERS)
    .map((provider) => provider.providerId)
  const hasOther = providers.some(
    (provider) => totalTokens(provider.counts) > 0 && !charted.includes(provider.providerId)
  )
  const chartKeys = hasOther ? [...charted, OTHER_PROVIDERS_KEY] : charted

  const buckets = starts.map((start, index) => {
    const segments = new Map<string, number>()
    for (const [providerId, value] of bucketProviders[index]) {
      const key = charted.includes(providerId) ? providerId : OTHER_PROVIDERS_KEY
      segments.set(key, (segments.get(key) ?? 0) + value)
    }
    return {
      start,
      totalTokens: [...segments.values()].reduce((sum, value) => sum + value, 0),
      segments: chartKeys
        .filter((key) => (segments.get(key) ?? 0) > 0)
        .map((key) => ({ key, totalTokens: segments.get(key) ?? 0 })),
    }
  })

  return {
    counts,
    buckets,
    chartKeys,
    providers,
    callTypes: [...callTypeCounts]
      .map(([callType, callTypeTotals]) => ({ callType, counts: callTypeTotals }))
      .sort(byUsage),
    devices: options.devices
      .map((device) => ({ device, counts: deviceCounts.get(device.id) ?? emptyTokenUsageCounts() }))
      .sort(byUsage),
  }
}

export const TOKEN_USAGE_ACTIVITY_WEEKS = 53
export const TOKEN_USAGE_ACTIVITY_LEVELS = 4

export interface TokenUsageActivityDay {
  date: Date
  totalTokens: number
  requests: number
  level: number
}

export interface TokenUsageActivity {
  weeks: { start: Date; days: (TokenUsageActivityDay | null)[] }[]
  totalTokens: number
  activeDays: number
}

function activityLevel(value: number, thresholds: number[]): number {
  return 1 + thresholds.filter((threshold) => value >= threshold).length
}

export function summarizeTokenUsageActivity(
  ledger: TokenUsageLedger,
  options: { deviceId: string; now: Date }
): TokenUsageActivity {
  const today = startOfDay(options.now)
  const currentWeek = startOfWeek(today)
  const firstDay = new Date(
    currentWeek.getFullYear(),
    currentWeek.getMonth(),
    currentWeek.getDate() - 7 * (TOKEN_USAGE_ACTIVITY_WEEKS - 1)
  )
  const rangeStart = toTokenUsageHourKey(firstDay)

  const days = new Map<string, { totalTokens: number; requests: number }>()
  for (const [deviceId, device] of Object.entries(ledger.devices)) {
    if (options.deviceId !== ALL_TOKEN_USAGE_DEVICES && deviceId !== options.deviceId) continue
    for (const [hour, entries] of Object.entries(device.hours)) {
      if (hour < rangeStart) continue
      const day = localDayKey(localDayOfHour(hour))
      const value = days.get(day) ?? { totalTokens: 0, requests: 0 }
      for (const entry of entries) {
        value.totalTokens += totalTokens(entry)
        value.requests += entry.requests
      }
      days.set(day, value)
    }
  }

  const sorted = [...days.values()]
    .map((value) => value.totalTokens)
    .filter((value) => value > 0)
    .sort((left, right) => left - right)
  const thresholds = Array.from(
    { length: TOKEN_USAGE_ACTIVITY_LEVELS - 1 },
    (_, index) => sorted[Math.floor(((index + 1) * sorted.length) / TOKEN_USAGE_ACTIVITY_LEVELS)] ?? 0
  )

  let total = 0
  let activeDays = 0
  const weeks = Array.from({ length: TOKEN_USAGE_ACTIVITY_WEEKS }, (_, weekIndex) => {
    const start = new Date(firstDay.getFullYear(), firstDay.getMonth(), firstDay.getDate() + 7 * weekIndex)
    return {
      start,
      days: Array.from({ length: 7 }, (_, dayIndex) => {
        const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + dayIndex)
        if (date > today) return null
        const value = days.get(localDayKey(date)) ?? { totalTokens: 0, requests: 0 }
        total += value.totalTokens
        if (value.requests > 0) activeDays += 1
        const level =
          value.requests === 0 ? 0 : value.totalTokens === 0 ? 1 : activityLevel(value.totalTokens, thresholds)
        return { date, ...value, level }
      }),
    }
  })
  return { weeks, totalTokens: total, activeDays }
}
