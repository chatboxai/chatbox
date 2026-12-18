import { z } from 'zod'
import {
  createEmptyTokenUsageLedger,
  TokenUsageDeviceLabelSchema,
  type TokenUsageHours,
  TokenUsageHoursSchema,
  TokenUsageIdentitySchema,
  type TokenUsageLedger,
  TokenUsageNameSchema,
  tokenUsageMonthOfHour,
} from './ledger'

export const TOKEN_USAGE_STORAGE_KEY = 'token-usage'
const MONTH_PATTERN = /^\d{4}-\d{2}$/

export function tokenUsageMonthStorageKey(month: string): string {
  return `${TOKEN_USAGE_STORAGE_KEY}:${month}`
}

const StoredProviderNamesSchema = z.record(z.string(), z.unknown()).transform((names) => {
  const valid: Record<string, string> = {}
  for (const [providerId, name] of Object.entries(names)) {
    const parsedName = TokenUsageNameSchema.safeParse(name)
    if (TokenUsageIdentitySchema.safeParse(providerId).success && parsedName.success)
      valid[providerId] = parsedName.data
  }
  return valid
})

const TokenUsageIndexSchema = z.object({
  version: z.literal(1),
  devices: z.record(TokenUsageIdentitySchema, z.object({ label: TokenUsageDeviceLabelSchema })),
  providerNames: StoredProviderNamesSchema,
  months: z.array(z.string().regex(MONTH_PATTERN)),
})
type TokenUsageIndex = z.output<typeof TokenUsageIndexSchema>

const TokenUsageMonthSchema = z.object({
  version: z.literal(1),
  devices: z.record(TokenUsageIdentitySchema, TokenUsageHoursSchema),
  eventIds: z.array(z.string()).optional(),
})
type TokenUsageMonth = z.infer<typeof TokenUsageMonthSchema>

export interface TokenUsageStoredLedger {
  ledger: TokenUsageLedger
  months: string[]
  eventIds: Map<string, string[]>
}

function parseIndex(value: unknown): TokenUsageIndex {
  const parsed = TokenUsageIndexSchema.safeParse(value)
  return parsed.success ? parsed.data : { version: 1, devices: {}, providerNames: {}, months: [] }
}

function parseMonth(value: unknown): TokenUsageMonth {
  const parsed = TokenUsageMonthSchema.safeParse(value)
  return parsed.success ? parsed.data : { version: 1, devices: {} }
}

export async function readTokenUsageLedger(
  get: (key: string) => Promise<unknown>,
  onlyMonths?: readonly string[]
): Promise<TokenUsageStoredLedger> {
  const index = parseIndex(await get(TOKEN_USAGE_STORAGE_KEY))
  const ledger = createEmptyTokenUsageLedger()
  ledger.providerNames = index.providerNames
  for (const [deviceId, device] of Object.entries(index.devices)) {
    ledger.devices[deviceId] = { label: device.label, hours: {} }
  }
  const eventIds = new Map<string, string[]>()
  for (const month of onlyMonths ?? index.months) {
    const stored = parseMonth(await get(tokenUsageMonthStorageKey(month)))
    if (stored.eventIds) eventIds.set(month, stored.eventIds)
    for (const [deviceId, hours] of Object.entries(stored.devices)) {
      const device = ledger.devices[deviceId] ?? { label: '', hours: {} }
      Object.assign(device.hours, hours)
      ledger.devices[deviceId] = device
    }
  }
  return { ledger, months: index.months, eventIds }
}

export function tokenUsageStorageValues(
  ledger: TokenUsageLedger,
  storedMonths: readonly string[],
  eventIds: ReadonlyMap<string, readonly string[]> = new Map()
): Map<string, unknown> {
  const months = new Map<string, Record<string, TokenUsageHours>>()
  for (const [deviceId, device] of Object.entries(ledger.devices)) {
    for (const [hour, entries] of Object.entries(device.hours)) {
      const month = tokenUsageMonthOfHour(hour)
      const devices = months.get(month) ?? {}
      const hours = devices[deviceId] ?? {}
      hours[hour] = entries
      devices[deviceId] = hours
      months.set(month, devices)
    }
  }
  const index: TokenUsageIndex = {
    version: 1,
    devices: Object.fromEntries(Object.entries(ledger.devices).map(([id, device]) => [id, { label: device.label }])),
    providerNames: ledger.providerNames,
    months: [...new Set([...storedMonths, ...months.keys()])].sort(),
  }
  const values = new Map<string, unknown>([[TOKEN_USAGE_STORAGE_KEY, index]])
  for (const [month, devices] of [...months].sort(([left], [right]) => left.localeCompare(right))) {
    const monthEventIds = eventIds.get(month)
    values.set(tokenUsageMonthStorageKey(month), {
      version: 1,
      devices,
      ...(monthEventIds ? { eventIds: [...monthEventIds] } : {}),
    } satisfies TokenUsageMonth)
  }
  return values
}
