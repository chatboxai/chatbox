import { z } from 'zod'

const count = z.number().int().nonnegative().finite()
const identity = z.string().min(1).max(4096)
export const TOKEN_USAGE_HOUR_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}$/

export const TOKEN_USAGE_COUNT_FIELDS = [
  'requests',
  'unreportedRequests',
  'inputTokens',
  'outputTokens',
  'reasoningTokens',
  'cachedInputTokens',
  'cacheWriteTokens',
  'cacheReportedInputTokens',
] as const
export type TokenUsageCountField = (typeof TOKEN_USAGE_COUNT_FIELDS)[number]
export type TokenUsageCounts = Record<TokenUsageCountField, number>

export const TokenUsageEntrySchema = z.object({
  providerId: identity,
  modelId: z.string().max(4096),
  callType: identity,
  requests: count,
  unreportedRequests: count,
  inputTokens: count,
  outputTokens: count,
  reasoningTokens: count,
  cachedInputTokens: count,
  cacheWriteTokens: count.default(0),
  cacheReportedInputTokens: count.default(0),
})
export type TokenUsageEntry = z.infer<typeof TokenUsageEntrySchema>

export const TokenUsageHoursSchema = z.record(
  z.string().regex(TOKEN_USAGE_HOUR_KEY_PATTERN),
  z.array(TokenUsageEntrySchema)
)
export type TokenUsageHours = z.infer<typeof TokenUsageHoursSchema>

export const TOKEN_USAGE_NAME_MAX_LENGTH = 256
export const TokenUsageNameSchema = z.string().max(TOKEN_USAGE_NAME_MAX_LENGTH)
export const TokenUsageDeviceLabelSchema = TokenUsageNameSchema
export const TokenUsageProviderNamesSchema = z.record(identity, TokenUsageNameSchema)
export const TokenUsageIdentitySchema = identity

const TokenUsageDeviceSchema = z.object({
  label: TokenUsageDeviceLabelSchema,
  hours: TokenUsageHoursSchema,
})
export type TokenUsageDevice = z.infer<typeof TokenUsageDeviceSchema>

export const TokenUsageLedgerSchema = z.object({
  version: z.literal(1),
  devices: z.record(identity, TokenUsageDeviceSchema),
  providerNames: TokenUsageProviderNamesSchema,
})
export type TokenUsageLedger = z.infer<typeof TokenUsageLedgerSchema>

export interface ReportedTokenUsage {
  inputTokens?: number
  outputTokens?: number
  reasoningTokens?: number
  cachedInputTokens?: number
  cacheWriteTokens?: number
}

export interface TokenUsageRecord {
  deviceId: string
  deviceLabel: string
  hour: string
  providerId: string
  providerName?: string
  modelId: string
  callType: string
  usage?: ReportedTokenUsage
}

export function createEmptyTokenUsageLedger(): TokenUsageLedger {
  return { version: 1, devices: {}, providerNames: {} }
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

export function toTokenUsageHourKey(date: Date): string {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}T${pad(date.getUTCHours())}`
}

export function parseTokenUsageHourKey(key: string): Date {
  const [year, month, day, hour] = key.split(/[-T]/).map(Number)
  return new Date(Date.UTC(year, month - 1, day, hour))
}

export function tokenUsageMonthOfHour(key: string): string {
  return key.slice(0, 7)
}

function tokens(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? Math.round(value) : 0
}

function sameIdentity(left: TokenUsageEntry, right: Pick<TokenUsageEntry, 'providerId' | 'modelId' | 'callType'>) {
  return left.providerId === right.providerId && left.modelId === right.modelId && left.callType === right.callType
}

export function toTokenUsageName(name: string): string {
  return name.slice(0, TOKEN_USAGE_NAME_MAX_LENGTH)
}

export function applyTokenUsageRecords(
  ledger: TokenUsageLedger,
  records: readonly TokenUsageRecord[]
): TokenUsageLedger {
  const next: TokenUsageLedger = structuredClone(ledger)
  for (const record of records) {
    const label = toTokenUsageName(record.deviceLabel)
    const device = next.devices[record.deviceId] ?? { label, hours: {} }
    device.label = label
    next.devices[record.deviceId] = device
    const entries = device.hours[record.hour] ?? []
    device.hours[record.hour] = entries
    let entry = entries.find((candidate) => sameIdentity(candidate, record))
    if (!entry) {
      entry = {
        providerId: record.providerId,
        modelId: record.modelId,
        callType: record.callType,
        requests: 0,
        unreportedRequests: 0,
        inputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        cacheReportedInputTokens: 0,
      }
      entries.push(entry)
    }
    entry.requests += 1
    const usage = record.usage
    if (!usage || (usage.inputTokens === undefined && usage.outputTokens === undefined)) {
      entry.unreportedRequests += 1
    } else {
      entry.inputTokens += tokens(usage.inputTokens)
      entry.outputTokens += tokens(usage.outputTokens)
      entry.reasoningTokens += tokens(usage.reasoningTokens)
      entry.cachedInputTokens += tokens(usage.cachedInputTokens)
      entry.cacheWriteTokens += tokens(usage.cacheWriteTokens)
      if (usage.cachedInputTokens !== undefined) entry.cacheReportedInputTokens += tokens(usage.inputTokens)
    }
    if (record.providerName) next.providerNames[record.providerId] = toTokenUsageName(record.providerName)
  }
  return next
}

function mergeEntries(current: readonly TokenUsageEntry[], incoming: readonly TokenUsageEntry[]): TokenUsageEntry[] {
  const merged = current.map((entry) => ({ ...entry }))
  for (const entry of incoming) {
    const existing = merged.find((candidate) => sameIdentity(candidate, entry))
    if (!existing) {
      merged.push({ ...entry })
      continue
    }
    for (const field of TOKEN_USAGE_COUNT_FIELDS) existing[field] = Math.max(existing[field], entry[field])
  }
  return merged
}

export function mergeTokenUsageLedgers(current: TokenUsageLedger, incoming: TokenUsageLedger): TokenUsageLedger {
  const devices: TokenUsageLedger['devices'] = structuredClone(current.devices)
  for (const [deviceId, device] of Object.entries(incoming.devices)) {
    const target = devices[deviceId]
    if (!target) {
      devices[deviceId] = structuredClone(device)
      continue
    }
    for (const [hour, entries] of Object.entries(device.hours)) {
      target.hours[hour] = mergeEntries(target.hours[hour] ?? [], entries)
    }
  }
  return {
    version: 1,
    devices,
    providerNames: { ...incoming.providerNames, ...current.providerNames },
  }
}
