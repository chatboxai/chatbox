// @vitest-environment jsdom

import { MantineProvider } from '@mantine/core'
import {
  directoryCollectingSiteFixture,
  directoryListFixture,
  directorySiteFixture,
} from '@shared/provider-directory/fixtures'
import { DirectoryListSchema, DirectorySiteDetailSchema } from '@shared/provider-directory/schema'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ProviderDirectoryDetail } from './ProviderDirectoryDetail'
import { ProviderDirectoryList } from './ProviderDirectoryList'

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  setSettings: vi.fn(),
  toast: vi.fn(),
  state: {
    providers: {} as Record<string, { apiKey?: string }>,
    customProviders: [] as Array<{
      id: string
      name: string
      type: string
      isCustom: true
      directoryListingId?: string
    }>,
  },
}))

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => mocks.navigate }))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string>) =>
      options ? key.replace(/{{(\w+)}}/g, (_, name) => options[name] ?? '') : key,
    i18n: { language: 'en' },
  }),
}))
vi.mock('@/stores/settingsStore', () => ({
  useSettingsStore: (selector: (state: unknown) => unknown) =>
    selector({ ...mocks.state, setSettings: mocks.setSettings }),
}))
vi.mock('@/stores/toastActions', () => ({ add: (...args: unknown[]) => mocks.toast(...args) }))
vi.mock('@/platform', () => ({ default: { openLink: vi.fn() } }))
vi.mock('@/packages/remote', () => ({
  fetchProviderDirectory: vi.fn(),
  fetchProviderDirectorySite: vi.fn(),
}))
beforeAll(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  mocks.state.customProviders = []
  mocks.state.providers = {}
})

function renderWithData(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['provider-directory'], DirectoryListSchema.parse(directoryListFixture))
  client.setQueryData(['provider-directory', '1'], DirectorySiteDetailSchema.parse(directorySiteFixture))
  client.setQueryData(['provider-directory', '4'], DirectorySiteDetailSchema.parse(directoryCollectingSiteFixture))
  return render(
    <MantineProvider>
      <QueryClientProvider client={client}>{node}</QueryClientProvider>
    </MantineProvider>
  )
}

describe('ProviderDirectoryList', () => {
  it('shows 7-day users and requests, "< 20" below the threshold and a review notice', () => {
    renderWithData(<ProviderDirectoryList />)
    const relay = screen.getByRole('button', { name: 'Example Relay' })
    expect(within(relay).getByText('1.2K')).toBeTruthy()
    expect(within(relay).getByText('356K')).toBeTruthy()
    expect(within(screen.getByRole('button', { name: 'Small Gateway' })).getByText('< 20')).toBeTruthy()
    const review = screen.getByRole('button', { name: 'Under Review API' })
    expect(within(review).getByText('Data under review')).toBeTruthy()
    expect(within(review).queryByText('5K')).toBeNull()
    const collecting = screen.getByRole('button', { name: 'Fresh Relay' })
    expect(within(collecting).getByText('Collecting data')).toBeTruthy()
    expect(within(collecting).queryByText('< 20')).toBeNull()
    expect(within(collecting).queryByText('Users (7 days)')).toBeNull()

    fireEvent.click(relay)
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: '/settings/provider/directory/$siteId',
      params: { siteId: '1' },
    })
  })

  it('filters by name', () => {
    renderWithData(<ProviderDirectoryList />)
    fireEvent.change(screen.getByPlaceholderText('Search providers'), { target: { value: 'gateway' } })
    expect(screen.queryByRole('button', { name: 'Example Relay' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Small Gateway' })).toBeTruthy()
  })

  it('filters by API host', () => {
    renderWithData(<ProviderDirectoryList />)
    fireEvent.change(screen.getByPlaceholderText('Search providers'), { target: { value: 'g.small.example' } })
    expect(screen.queryByRole('button', { name: 'Example Relay' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Small Gateway' })).toBeTruthy()
  })
})

describe('ProviderDirectoryDetail', () => {
  it('shows per-model metrics with insufficient data for missing values', () => {
    renderWithData(<ProviderDirectoryDetail siteId="1" />)
    const gpt = screen.getByText('gpt-6.2').parentElement as HTMLElement
    expect(within(gpt).getByText('820 ms / 2.4 s')).toBeTruthy()
    expect(within(gpt).getByText('98.7%')).toBeTruthy()
    expect(within(gpt).getByText('1.3%')).toBeTruthy()
    expect(within(gpt).getByText('62.4 tok/s')).toBeTruthy()
    const deepseek = screen.getByText('deepseek-v4').parentElement as HTMLElement
    expect(within(deepseek).getAllByText('Insufficient data')).toHaveLength(4)
    expect(screen.getByText('Collected from Chatbox users who enabled data reporting.')).toBeTruthy()
    expect(screen.getByText('Report this provider')).toBeTruthy()
  })

  it('shows the collecting notice instead of counts and model metrics', () => {
    renderWithData(<ProviderDirectoryDetail siteId="4" />)
    expect(screen.getAllByText('Collecting data')).toHaveLength(2)
    expect(screen.queryByText('< 20')).toBeNull()
    expect(screen.queryByText('Requests (7 days)')).toBeNull()
    expect(screen.queryByText('Insufficient data')).toBeNull()
    expect(screen.queryByText('claude-sonnet-5')).toBeNull()
    expect(screen.getByRole('button', { name: 'Add to my providers' })).toBeTruthy()
  })

  it('imports the listing as a custom provider and opens it for the API key', () => {
    renderWithData(<ProviderDirectoryDetail siteId="1" />)
    fireEvent.click(screen.getByRole('button', { name: 'Add to my providers' }))
    const update = mocks.setSettings.mock.calls[0][0]
    const [provider] = update.customProviders
    expect(provider).toMatchObject({ name: 'Example Relay', directoryListingId: '1', isCustom: true })
    expect(update.providers[provider.id]).toMatchObject({
      apiHost: 'https://api.relay.example.com',
      apiKey: '',
      endpoints: { claude: { apiHost: 'https://claude.relay.example.com' } },
    })
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: '/settings/provider/$providerId',
      params: { providerId: provider.id },
    })
  })

  it('offers to open or update a provider already imported from the listing', () => {
    mocks.state.customProviders = [
      { id: 'custom-provider-1', name: 'Relay', type: 'openai', isCustom: true, directoryListingId: '1' },
    ]
    renderWithData(<ProviderDirectoryDetail siteId="1" />)
    expect(screen.queryByRole('button', { name: 'Add to my providers' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: '/settings/provider/$providerId',
      params: { providerId: 'custom-provider-1' },
    })
    expect(screen.getByRole('button', { name: 'Update from directory' })).toBeTruthy()
  })
})
