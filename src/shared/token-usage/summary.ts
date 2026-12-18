import {
  parseTokenUsageHourKey,
  TOKEN_USAGE_COUNT_FIELDS,
  type TokenUsageCounts,
  type TokenUsageEntry,
  type TokenUsageLedger,
} from './ledger'

export type TokenUsageGranularity = 'today' | 'hours' | 'day' | 'week'
export const ALL_TOKEN_USAGE_DEVICES = 'all'

export const TOKEN_USAGE_DAY_BUCKETS = 14
export const TOKEN_USAGE_WEEK_BUCKETS = 12
export const TOKEN_USAGE_HOUR_BUCKETS = 24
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

export interface TokenUsageFilter {
  providerId?: string
  modelId?: string
}

export interface TokenUsageModelOption {
  providerId: string
  modelIds: string[]
}

export interface TokenUsageSummary {
  counts: TokenUsageCounts
  buckets: TokenUsageChartBucket[]
  chartKeys: string[]
  chartSegment: 'provider' | 'model'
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
    cacheWriteTokens: 0,
    cacheReportedInputTokens: 0,
  }
}

export function reportedRequests(counts: Pick<TokenUsageCounts, 'requests' | 'unreportedRequests'>): number {
  return counts.requests - counts.unreportedRequests
}

export function cacheHitRate(
  counts: Pick<TokenUsageCounts, 'cachedInputTokens' | 'cacheReportedInputTokens'>
): number | undefined {
  return counts.cacheReportedInputTokens > 0
    ? Math.min(counts.cachedInputTokens / counts.cacheReportedInputTokens, 1)
    : undefined
}

function matchesFilter(entry: TokenUsageEntry, filter: TokenUsageFilter | undefined): boolean {
  if (filter?.providerId !== undefined && entry.providerId !== filter.providerId) return false
  if (filter?.modelId !== undefined && entry.modelId !== filter.modelId) return false
  return true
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

const HOUR_MS = 60 * 60 * 1000

export function tokenUsageHourMidpoint(hour: string): Date {
  return new Date(parseTokenUsageHourKey(hour).getTime() + HOUR_MS / 2)
}

function startOfRealHour(date: Date): Date {
  return new Date(Math.floor(date.getTime() / HOUR_MS) * HOUR_MS)
}

function nextDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1)
}

function hourStartsOfDay(day: Date): Date[] {
  const dayEnd = nextDay(day).getTime()
  const starts: Date[] = []
  for (let time = startOfRealHour(day).getTime(); time + HOUR_MS / 2 < dayEnd; time += HOUR_MS) {
    if (time + HOUR_MS / 2 >= day.getTime()) starts.push(new Date(time))
  }
  return starts
}

export function getTokenUsageBucketStarts(granularity: TokenUsageGranularity, now: Date): Date[] {
  if (granularity === 'today') return hourStartsOfDay(startOfDay(now))
  if (granularity === 'hours') {
    const hour = startOfRealHour(now).getTime()
    return Array.from(
      { length: TOKEN_USAGE_HOUR_BUCKETS },
      (_, index) => new Date(hour - (TOKEN_USAGE_HOUR_BUCKETS - 1 - index) * HOUR_MS)
    )
  }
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

function bucketEnd(granularity: TokenUsageGranularity, lastStart: Date): Date {
  switch (granularity) {
    case 'today':
    case 'hours':
      return new Date(lastStart.getTime() + HOUR_MS)
    case 'day':
      return nextDay(lastStart)
    case 'week':
      return new Date(lastStart.getFullYear(), lastStart.getMonth(), lastStart.getDate() + 7)
  }
}

function bucketIndex(starts: readonly Date[], end: Date, hour: string): number {
  const time = tokenUsageHourMidpoint(hour).getTime()
  if (time < starts[0].getTime() || time >= end.getTime()) return -1
  let index = starts.length - 1
  while (index > 0 && starts[index].getTime() > time) index -= 1
  return index
}

export function listTokenUsageModels(ledger: TokenUsageLedger, deviceId: string): TokenUsageModelOption[] {
  const models = new Map<string, Set<string>>()
  for (const [id, device] of Object.entries(ledger.devices)) {
    if (deviceId !== ALL_TOKEN_USAGE_DEVICES && id !== deviceId) continue
    for (const entries of Object.values(device.hours)) {
      for (const entry of entries) {
        const ids = models.get(entry.providerId) ?? new Set<string>()
        ids.add(entry.modelId)
        models.set(entry.providerId, ids)
      }
    }
  }
  return [...models]
    .map(([providerId, ids]) => ({ providerId, modelIds: [...ids].sort((left, right) => left.localeCompare(right)) }))
    .sort((left, right) => left.providerId.localeCompare(right.providerId))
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
    filter?: TokenUsageFilter
  }
): TokenUsageSummary {
  const starts = getTokenUsageBucketStarts(options.granularity, options.now)
  const end = bucketEnd(options.granularity, starts[starts.length - 1])
  const chartSegment = options.filter?.providerId !== undefined ? 'model' : 'provider'
  const segmentKey = (entry: TokenUsageEntry) => (chartSegment === 'model' ? entry.modelId : entry.providerId)

  const counts = emptyTokenUsageCounts()
  const providerCounts = new Map<string, TokenUsageCounts>()
  const modelCounts = new Map<string, Map<string, TokenUsageCounts>>()
  const callTypeCounts = new Map<string, TokenUsageCounts>()
  const deviceCounts = new Map<string, TokenUsageCounts>()
  const bucketProviders = starts.map(() => new Map<string, number>())

  for (const [deviceId, device] of Object.entries(ledger.devices)) {
    if (options.deviceId !== ALL_TOKEN_USAGE_DEVICES && deviceId !== options.deviceId) continue
    for (const [hour, entries] of Object.entries(device.hours)) {
      const bucket = bucketIndex(starts, end, hour)
      if (bucket < 0) continue
      for (const entry of entries) {
        if (!matchesFilter(entry, options.filter)) continue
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
        providers.set(segmentKey(entry), (providers.get(segmentKey(entry)) ?? 0) + totalTokens(entry))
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

  const segments: { key: string; counts: TokenUsageCounts }[] =
    chartSegment === 'model'
      ? providers.flatMap((provider) => provider.models.map((model) => ({ key: model.modelId, counts: model.counts })))
      : providers.map((provider) => ({ key: provider.providerId, counts: provider.counts }))
  const charted = segments
    .filter((segment) => totalTokens(segment.counts) > 0)
    .slice(0, TOKEN_USAGE_CHART_PROVIDERS)
    .map((segment) => segment.key)
  const hasOther = segments.some((segment) => totalTokens(segment.counts) > 0 && !charted.includes(segment.key))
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
    chartSegment,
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
  options: { deviceId: string; now: Date; filter?: TokenUsageFilter }
): TokenUsageActivity {
  const today = startOfDay(options.now)
  const currentWeek = startOfWeek(today)
  const firstDay = new Date(
    currentWeek.getFullYear(),
    currentWeek.getMonth(),
    currentWeek.getDate() - 7 * (TOKEN_USAGE_ACTIVITY_WEEKS - 1)
  )

  const days = new Map<string, { totalTokens: number; requests: number }>()
  for (const [deviceId, device] of Object.entries(ledger.devices)) {
    if (options.deviceId !== ALL_TOKEN_USAGE_DEVICES && deviceId !== options.deviceId) continue
    for (const [hour, entries] of Object.entries(device.hours)) {
      const midpoint = tokenUsageHourMidpoint(hour)
      if (midpoint < firstDay) continue
      const day = localDayKey(midpoint)
      const value = days.get(day) ?? { totalTokens: 0, requests: 0 }
      for (const entry of entries) {
        if (!matchesFilter(entry, options.filter)) continue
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
