import { describe, expect, it, vi } from 'vitest'
import type { ProviderSettings } from '../types/settings'
import { formatBalanceCheckedAt, getProviderBalanceTarget } from './balance'

function targetFor(provider: string, settings: ProviderSettings, platform: 'desktop' | 'mobile' = 'desktop') {
  return getProviderBalanceTarget(provider, { providers: { [provider]: settings } }, platform)
}

function query(provider: string, apiKey = 'fixture-key') {
  const resolved = targetFor(provider, { apiKey })?.query
  if (!resolved) throw new Error('Missing fixture provider query')
  return resolved
}

function response(payload: unknown, status = 200) {
  return vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(payload), { status }))
}

describe('provider balance', () => {
  it('reads each DeepSeek currency with integer precision', async () => {
    const fetchFn = response({
      balance_infos: [
        { currency: 'CNY', total_balance: '100.123456789', granted_balance: '0', topped_up_balance: '100.123456789' },
        { currency: 'USD', total_balance: '0.000000001' },
      ],
    })
    const snapshot = await query('deepseek').load(fetchFn)
    expect(fetchFn).toHaveBeenCalledWith(
      'https://api.deepseek.com/user/balance',
      expect.objectContaining({
        method: 'GET',
        headers: { Authorization: 'Bearer fixture-key' },
        redirect: 'error',
        credentials: 'omit',
      })
    )
    expect(snapshot.kind).toBe('account')
    expect(snapshot.amounts).toMatchObject([
      { currency: 'CNY', availableNanos: 100123456789, cashNanos: 100123456789, grantedNanos: 0 },
      { currency: 'USD', availableNanos: 1 },
    ])
    expect(JSON.stringify(snapshot)).not.toContain('fixture-key')
  })

  it.each([
    ['moonshot-cn', 'cn', 'CNY'],
    ['moonshot', 'ai', 'USD'],
  ])('honors %s account balance even when the cash component is in arrears', async (provider, tld, currency) => {
    const fetchFn = response({
      code: 0,
      status: true,
      data: { available_balance: 0.25, cash_balance: -0.1, voucher_balance: 0.25 },
    })
    const snapshot = await query(provider).load(fetchFn)
    expect(fetchFn.mock.calls[0][0]).toBe(`https://api.moonshot.${tld}/v1/users/me/balance`)
    expect(snapshot.amounts).toMatchObject([
      { currency, availableNanos: 250000000, cashNanos: -100000000, grantedNanos: 250000000 },
    ])
  })

  it.each([
    [10, 0, false, 0],
    [null, null, true, undefined],
  ] as const)(
    'keeps an exhausted OpenRouter key distinct from a key without a cap',
    async (limit, remaining, noKeyCap, availableNanos) => {
      const fetchFn = response({ data: { limit, limit_remaining: remaining } })
      const snapshot = await query('openrouter').load(fetchFn)
      expect(snapshot.kind).toBe('key_limit')
      expect(snapshot.amounts).toMatchObject([{ currency: 'USD', noKeyCap, availableNanos }])
      expect(fetchFn.mock.calls[0][0]).toBe('https://openrouter.ai/api/v1/key')
    }
  )

  it('reports rejected credentials, malformed responses and network failures', async () => {
    const openRouter = query('openrouter')
    await expect(openRouter.load(response({ error: 'secret-error-body' }, 403))).rejects.toMatchObject({
      reason: 'credentials',
    })
    await expect(openRouter.load(response({ data: {} }))).rejects.toMatchObject({ reason: 'response' })
    await expect(openRouter.load(response({ data: { limit: 1e10, limit_remaining: 1e10 } }))).rejects.toMatchObject({
      reason: 'response',
    })
    await expect(
      openRouter.load(vi.fn<typeof fetch>().mockRejectedValue(new TypeError('offline')))
    ).rejects.toMatchObject({ reason: 'network' })
  })

  it('separates cache scopes by credential and endpoint form', () => {
    expect(query('moonshot', 'old-key').scopeId).not.toBe(query('moonshot', 'new-key').scopeId)
    expect(
      targetFor('moonshot-cn', { apiKey: 'fixture-key', apiHost: 'https://api.moonshot.cn/v1/chat/completions' })?.query
        ?.scopeId
    ).toBe(query('moonshot-cn').scopeId)
    expect(
      targetFor('deepseek', { apiKey: 'fixture-key', apiHost: 'https://api.deepseek.com/v1/' })?.query?.scopeId
    ).toBe(query('deepseek').scopeId)
  })

  it('offers billing links only for official API keys', () => {
    for (const provider of ['openai', 'openai-responses', 'claude', 'gemini']) {
      const target = targetFor(provider, { apiKey: 'fixture' })
      expect(target?.billingUrl).toMatch(/^https:\/\//)
      expect(target?.query).toBeUndefined()
    }
    expect(targetFor('custom', { apiHost: 'https://api.deepseek.com', apiKey: 'fixture' })).toBeUndefined()
    expect(targetFor('deepseek', {})).toBeUndefined()
    for (const apiHost of [
      'http://api.deepseek.com',
      'https://api.deepseek.com:8080',
      'https://api.deepseek.com.other.host',
      'https://api.deepseek.com/v1?key=x',
      'https://x@api.deepseek.com',
      'https://api.deepseek.com/tenant',
    ]) {
      expect(targetFor('deepseek', { apiHost, apiKey: 'fixture' })).toBeUndefined()
    }
  })

  it('hides the balance while desktop OAuth is the active credential', () => {
    const settings: ProviderSettings = {
      apiKey: 'fixture',
      activeAuthMode: 'oauth',
      oauth: { accessToken: 'oauth-token', refreshToken: '', expiresAt: 1 },
    }
    expect(targetFor('openai', settings, 'desktop')).toBeUndefined()
    expect(targetFor('openai', settings, 'mobile')?.billingUrl).toMatch(/^https:\/\//)
  })
})

describe('formatBalanceCheckedAt', () => {
  it('shows only the time for a check made today and the date for an older one', () => {
    const now = new Date(2026, 11, 8, 18, 0).getTime()
    expect(formatBalanceCheckedAt(new Date(2026, 11, 8, 11, 55, 8).getTime(), 'en-US', now)).toBe('11:55 AM')
    expect(formatBalanceCheckedAt(new Date(2026, 11, 7, 11, 55).getTime(), 'en-US', now)).toBe('Dec 7, 2026, 11:55 AM')
  })
})
