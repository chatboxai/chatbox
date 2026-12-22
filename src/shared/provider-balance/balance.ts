import Big from 'big.js'
import { v5 as uuidv5 } from 'uuid'
import { z } from 'zod'
import { mergeSharedOAuthProviderSettings } from '../oauth/provider-mapping'
import { isUsingOAuth } from '../oauth/resolve-auth'
import type { PlatformType } from '../platform'
import { ModelProviderEnum } from '../types/provider'
import type { ProviderSettings, Settings } from '../types/settings'

export interface BalanceAmount {
  currency: string
  availableNanos?: number
  cashNanos?: number
  grantedNanos?: number
  noKeyCap: boolean
}

export type BalanceKind = 'account' | 'key_limit'

export interface BalanceSnapshot {
  kind: BalanceKind
  fetchedAtMs: number
  amounts: BalanceAmount[]
}

export interface ProviderBalanceTarget {
  providerId: string
  billingUrl: string
  query?: {
    kind: BalanceKind
    scopeId: string
    load: (fetchFn: typeof fetch, signal?: AbortSignal) => Promise<BalanceSnapshot>
  }
}

export class BalanceRefreshError extends Error {
  constructor(public readonly reason: 'credentials' | 'network' | 'response' | 'timeout') {
    super(`Provider balance: ${reason}`)
  }
}

interface BalanceProvider {
  host: string
  paths: string[]
  billingUrl: string
  query?: { path: string; kind: BalanceKind; parse: (payload: unknown) => BalanceAmount[] }
}

const money = z.union([z.number().finite(), z.string().min(1).max(80)]).transform((value) => {
  const nanos = new Big(value).times(1_000_000_000).round(0, Big.roundHalfUp).toNumber()
  if (!Number.isSafeInteger(nanos)) throw new BalanceRefreshError('response')
  return nanos
})

function deepSeekAmounts(payload: unknown): BalanceAmount[] {
  const entry = z.object({
    currency: z.enum(['CNY', 'USD']),
    total_balance: money,
    granted_balance: money.nullish(),
    topped_up_balance: money.nullish(),
  })
  const { balance_infos } = z.object({ balance_infos: z.array(entry).min(1) }).parse(payload)
  if (new Set(balance_infos.map((info) => info.currency)).size !== balance_infos.length) {
    throw new BalanceRefreshError('response')
  }
  return balance_infos.map((info) => ({
    currency: info.currency,
    availableNanos: info.total_balance,
    cashNanos: info.topped_up_balance ?? undefined,
    grantedNanos: info.granted_balance ?? undefined,
    noKeyCap: false,
  }))
}

function moonshotAmounts(currency: string, payload: unknown): BalanceAmount[] {
  const { data } = z
    .object({
      code: z.literal(0),
      status: z.literal(true).optional(),
      data: z.object({ available_balance: money, cash_balance: money.nullish(), voucher_balance: money.nullish() }),
    })
    .parse(payload)
  return [
    {
      currency,
      availableNanos: data.available_balance,
      cashNanos: data.cash_balance ?? undefined,
      grantedNanos: data.voucher_balance ?? undefined,
      noKeyCap: false,
    },
  ]
}

function openRouterAmounts(payload: unknown): BalanceAmount[] {
  const { data } = z
    .object({
      data: z.union([
        z.object({ limit: z.literal(null), limit_remaining: z.literal(null) }),
        z.object({ limit: z.number().finite(), limit_remaining: money }),
      ]),
    })
    .parse(payload)
  return [
    { currency: 'USD', availableNanos: data.limit_remaining ?? undefined, noKeyCap: data.limit_remaining === null },
  ]
}

const chatCompletionsPaths = ['', '/v1', '/v1/chat/completions']

const openAI: BalanceProvider = {
  host: 'api.openai.com',
  paths: [...chatCompletionsPaths, '/chat/completions'],
  billingUrl: 'https://platform.openai.com/settings/organization/billing/overview',
}

const balanceProviders = new Map<string, BalanceProvider>([
  [ModelProviderEnum.OpenAI, openAI],
  [ModelProviderEnum.OpenAIResponses, { ...openAI, paths: ['', '/v1', '/responses', '/v1/responses'] }],
  [
    ModelProviderEnum.Claude,
    { host: 'api.anthropic.com', paths: ['', '/v1'], billingUrl: 'https://platform.claude.com/settings/billing' },
  ],
  [
    ModelProviderEnum.Gemini,
    {
      host: 'generativelanguage.googleapis.com',
      paths: ['', '/v1beta', '/v1'],
      billingUrl: 'https://aistudio.google.com/billing',
    },
  ],
  [
    ModelProviderEnum.DeepSeek,
    {
      host: 'api.deepseek.com',
      paths: ['', '/v1'],
      billingUrl: 'https://platform.deepseek.com',
      query: { path: '/user/balance', kind: 'account', parse: deepSeekAmounts },
    },
  ],
  [
    ModelProviderEnum.Moonshot,
    {
      host: 'api.moonshot.ai',
      paths: chatCompletionsPaths,
      billingUrl: 'https://platform.kimi.ai/console',
      query: { path: '/v1/users/me/balance', kind: 'account', parse: (payload) => moonshotAmounts('USD', payload) },
    },
  ],
  [
    ModelProviderEnum.MoonshotCN,
    {
      host: 'api.moonshot.cn',
      paths: chatCompletionsPaths,
      billingUrl: 'https://platform.kimi.com/console',
      query: { path: '/v1/users/me/balance', kind: 'account', parse: (payload) => moonshotAmounts('CNY', payload) },
    },
  ],
  [
    ModelProviderEnum.OpenRouter,
    {
      host: 'openrouter.ai',
      paths: ['', '/api', '/api/v1'],
      billingUrl: 'https://openrouter.ai/settings/credits',
      query: { path: '/api/v1/key', kind: 'key_limit', parse: openRouterAmounts },
    },
  ],
])

function usesOfficialHost(provider: BalanceProvider, apiHost?: string) {
  const host = apiHost?.trim()
  if (!host) return true
  try {
    const url = new URL(host.includes('://') ? host : `https://${host}`)
    return (
      url.origin === `https://${provider.host}` &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      provider.paths.includes(url.pathname.replace(/\/$/, ''))
    )
  } catch {
    return false
  }
}

const BALANCE_REQUEST_TIMEOUT_MS = 15_000

async function requestBalance(
  url: string,
  apiKey: string,
  fetchFn: typeof fetch,
  signal: AbortSignal | undefined
): Promise<Response> {
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal?.addEventListener('abort', abort)
  const timer = setTimeout(abort, BALANCE_REQUEST_TIMEOUT_MS)
  try {
    const init = {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: controller.signal as unknown as NonNullable<RequestInit['signal']>,
      redirect: 'error' as const,
      credentials: 'omit' as const,
      cache: 'no-store' as const,
    }
    return await fetchFn(url, init)
  } catch {
    throw new BalanceRefreshError(controller.signal.aborted && !signal?.aborted ? 'timeout' : 'network')
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

function getTarget(providerId: string, settings: ProviderSettings, platform: PlatformType) {
  const provider = balanceProviders.get(providerId)
  const apiKey = settings.apiKey?.trim()
  if (!provider || !apiKey || isUsingOAuth(settings, platform) || !usesOfficialHost(provider, settings.apiHost)) {
    return undefined
  }
  const target: ProviderBalanceTarget = { providerId, billingUrl: provider.billingUrl }
  const query = provider.query
  if (!query) return target
  const url = `https://${provider.host}${query.path}`
  return {
    ...target,
    query: {
      kind: query.kind,
      scopeId: uuidv5(JSON.stringify(['chatbox:provider-balance:v1', providerId, url, apiKey]), uuidv5.URL),
      async load(fetchFn, signal) {
        const response = await requestBalance(url, apiKey, fetchFn, signal)
        if (response.status === 401 || response.status === 403) throw new BalanceRefreshError('credentials')
        if (!response.ok) throw new BalanceRefreshError('response')
        try {
          const payload: unknown = await response.json()
          return { kind: query.kind, fetchedAtMs: Date.now(), amounts: query.parse(payload) }
        } catch {
          throw new BalanceRefreshError('response')
        }
      },
    },
  } satisfies ProviderBalanceTarget
}

export function getProviderBalanceTarget(
  providerId: string,
  settings: Pick<Settings, 'providers'>,
  platform: PlatformType
): ProviderBalanceTarget | undefined {
  return getTarget(providerId, mergeSharedOAuthProviderSettings(providerId, settings.providers), platform)
}

export function formatBalanceMoney(nanos: number, currency: string, locale?: string) {
  return new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 9 }).format(nanos / 1e9)
}

export function formatBalanceCheckedAt(fetchedAtMs: number, locale?: string, nowMs = Date.now()) {
  const checkedAt = new Date(fetchedAtMs)
  return checkedAt.toDateString() === new Date(nowMs).toDateString()
    ? checkedAt.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
    : checkedAt.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })
}
