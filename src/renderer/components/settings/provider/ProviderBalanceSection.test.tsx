// @vitest-environment jsdom
import { MantineProvider } from '@mantine/core'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ProviderBalanceSection } from './ProviderBalanceSection'

const state = vi.hoisted(() => ({ providers: {} as Record<string, { apiKey?: string; apiHost?: string }> }))

vi.mock('@/platform', () => ({ default: { type: 'desktop', openLink: vi.fn() } }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }))
vi.mock('@/stores/settingsStore', () => ({
  useSettingsStore: (select: (value: typeof state) => unknown) => select(state),
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderSection(providerId: string, fetchFn = vi.fn<typeof fetch>()) {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  vi.stubGlobal('fetch', fetchFn)
  render(
    <MantineProvider>
      <TooltipProvider>
        <QueryClientProvider client={new QueryClient()}>
          <ProviderBalanceSection providerId={providerId} />
        </QueryClientProvider>
      </TooltipProvider>
    </MantineProvider>
  )
  return fetchFn
}

function json(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), { status })
}

it('shows the balance of the provider being edited with its details', async () => {
  state.providers = { deepseek: { apiKey: 'sk-fixture' } }
  const fetchFn = renderSection(
    'deepseek',
    vi.fn<typeof fetch>().mockResolvedValue(
      json({
        balance_infos: [{ currency: 'CNY', total_balance: '42.18', granted_balance: '2.18', topped_up_balance: '40' }],
      })
    )
  )
  expect(screen.getByText('Balance')).toBeTruthy()
  expect(await screen.findByText(/42\.18/)).toBeTruthy()
  expect(screen.getByText('Cash balance CN¥40.00 · Granted balance CN¥2.18')).toBeTruthy()
  expect(screen.getByText(/Last checked/)).toBeTruthy()
  expect(fetchFn).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
  await vi.waitFor(() => expect(fetchFn).toHaveBeenCalledTimes(2))
})

it('shows the remaining key allowance and reports a failed refresh', async () => {
  state.providers = { openrouter: { apiKey: 'sk-fixture' } }
  renderSection('openrouter', vi.fn<typeof fetch>().mockResolvedValue(json({ error: 'denied' }, 401)))
  expect(await screen.findByRole('status')).toBeTruthy()
  expect(screen.getByText(/Key allowance/)).toBeTruthy()
})

it('offers only the billing dashboard when the provider has no balance query', () => {
  state.providers = { openai: { apiKey: 'sk-fixture' } }
  const fetchFn = renderSection('openai')
  expect(screen.getByRole('button', { name: 'Billing dashboard' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull()
  expect(fetchFn).not.toHaveBeenCalled()
})

it.each([
  ['no API key', { deepseek: {} }],
  ['a custom API host', { deepseek: { apiKey: 'sk-fixture', apiHost: 'https://proxy.example.com/v1' } }],
  ['a provider without billing support', { groq: { apiKey: 'sk-fixture' } }],
])('hides the section for %s', (_, providers) => {
  state.providers = providers
  const fetchFn = renderSection(Object.keys(providers)[0])
  expect(screen.queryByText('Balance')).toBeNull()
  expect(fetchFn).not.toHaveBeenCalled()
})
