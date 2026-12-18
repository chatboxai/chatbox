// @vitest-environment jsdom

import { MantineProvider } from '@mantine/core'
import { directorySiteFixture } from '@shared/provider-directory/fixtures'
import { DirectorySiteDetailSchema } from '@shared/provider-directory/schema'
import { ModelProviderType, type ProviderModelInfo } from '@shared/types'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { CustomProviderHostMatchHint } from './CustomProviderHostMatchHint'

const mocks = vi.hoisted(() => ({
  hideForStoreReview: false,
  fetchProviderDirectoryMatch: vi.fn(),
  fetchProviderDirectorySite: vi.fn(),
  setSettings: vi.fn(),
  toast: vi.fn(),
  navigate: vi.fn(),
  state: {
    providers: {} as Record<string, Record<string, unknown>>,
    customProviders: [] as Array<Record<string, unknown>>,
  },
}))

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => mocks.navigate }))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string>) =>
      options ? key.replace(/{{(\w+)}}/g, (_, name) => options[name] ?? '') : key,
  }),
}))
vi.mock('@/hooks/useStoreReview', () => ({ useStoreReview: () => mocks.hideForStoreReview }))
vi.mock('@/stores/toastActions', () => ({ add: (...args: unknown[]) => mocks.toast(...args) }))
vi.mock('@/stores/settingsStore', () => ({
  settingsStore: {
    getState: () => ({
      ...mocks.state,
      setSettings: mocks.setSettings,
    }),
  },
}))
vi.mock('@/packages/remote', () => ({
  fetchProviderDirectory: vi.fn(),
  fetchProviderDirectoryMatch: (...args: unknown[]) => mocks.fetchProviderDirectoryMatch(...args),
  fetchProviderDirectorySite: (...args: unknown[]) => mocks.fetchProviderDirectorySite(...args),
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
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
  mocks.hideForStoreReview = false
  mocks.state.customProviders = []
  mocks.state.providers = {}
  mocks.navigate.mockClear()
})

interface HintProps {
  providerId: string
  providerType?: ModelProviderType
  apiHost: string | undefined
  apiPath?: string
  models?: ProviderModelInfo[]
  directoryListingId?: string
}

function hintElement(props: HintProps, client: QueryClient) {
  return (
    <MantineProvider>
      <QueryClientProvider client={client}>
        <CustomProviderHostMatchHint
          providerId={props.providerId}
          providerType={props.providerType ?? ModelProviderType.OpenAI}
          apiHost={props.apiHost}
          apiPath={props.apiPath}
          models={props.models}
          directoryListingId={props.directoryListingId}
        />
      </QueryClientProvider>
    </MantineProvider>
  )
}

function renderHint(props: HintProps) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(hintElement(props, client))
  return { ...view, rerenderHint: (next: HintProps) => view.rerender(hintElement(next, client)) }
}

async function flushDebounceAndQueries() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(450)
  })
}

describe('CustomProviderHostMatchHint', () => {
  const siteDetail = DirectorySiteDetailSchema.parse(directorySiteFixture)
  const singleHostSiteDetail = DirectorySiteDetailSchema.parse({
    ...directorySiteFixture,
    endpoints: directorySiteFixture.endpoints.map((endpoint) => ({
      ...endpoint,
      api_host: 'https://api.relay.example.com',
    })),
  })

  it('auto-fills a blank custom provider in place and keeps its API key', async () => {
    vi.useFakeTimers()
    mocks.state.customProviders = [{ id: 'custom-1', name: 'My Relay', type: ModelProviderType.Claude, isCustom: true }]
    mocks.state.providers = {
      'custom-1': { apiKey: 'sk-my-secret', apiHost: 'https://api.relay.example.com/v1' },
    }
    mocks.fetchProviderDirectoryMatch.mockResolvedValue(singleHostSiteDetail)

    renderHint({ providerId: 'custom-1', apiHost: 'https://api.relay.example.com/v1' })
    await flushDebounceAndQueries()

    expect(mocks.fetchProviderDirectoryMatch).toHaveBeenCalledWith('api.relay.example.com', expect.anything())
    expect(screen.getByText('Matched Example Relay in provider directory')).toBeTruthy()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Auto-fill & import' }))
      await Promise.resolve()
    })

    expect(mocks.fetchProviderDirectorySite).not.toHaveBeenCalled()
    expect(mocks.setSettings).toHaveBeenCalledTimes(1)
    const update = mocks.setSettings.mock.calls[0][0]
    expect(update.customProviders[0]).toMatchObject({
      id: 'custom-1',
      name: 'Example Relay',
      type: ModelProviderType.OpenAI,
      directoryListingId: '1',
    })
    expect(update.providers['custom-1']).toMatchObject({
      apiKey: 'sk-my-secret',
      apiHost: 'https://api.relay.example.com',
      apiPath: '/v1/chat/completions',
      endpoints: { claude: { apiHost: 'https://api.relay.example.com' } },
    })
    expect(update.providers['custom-1'].models).toHaveLength(3)
    expect(mocks.toast).toHaveBeenCalledWith('Provider imported successfully')
    expect(mocks.navigate).not.toHaveBeenCalled()
  })

  it('imports an existing configuration as a new provider without changing the current one', async () => {
    vi.useFakeTimers()
    mocks.state.customProviders = [{ id: 'custom-1', name: 'My Relay', type: ModelProviderType.Claude, isCustom: true }]
    mocks.state.providers = {
      'custom-1': {
        apiKey: 'sk-my-secret',
        apiHost: 'https://api.relay.example.com/custom/chat',
        apiPath: '/custom/chat',
        models: [{ modelId: 'my-model', type: 'chat' }],
      },
    }
    mocks.fetchProviderDirectoryMatch.mockResolvedValue(siteDetail)

    renderHint({
      providerId: 'custom-1',
      apiHost: 'https://api.relay.example.com/custom/chat',
      apiPath: '/custom/chat',
      models: [{ modelId: 'my-model', type: 'chat' }],
    })
    await flushDebounceAndQueries()

    expect(screen.getByText('Matched Example Relay in provider directory')).toBeTruthy()
    expect(
      screen.getByText(
        'Create a separate provider from the directory. Its requests go to another host, so enter the API key after importing.'
      )
    ).toBeTruthy()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Import as new provider' }))
      await Promise.resolve()
    })

    expect(mocks.fetchProviderDirectoryMatch).toHaveBeenCalledTimes(1)
    expect(mocks.fetchProviderDirectorySite).not.toHaveBeenCalled()
    expect(mocks.setSettings).toHaveBeenCalledTimes(1)
    const update = mocks.setSettings.mock.calls[0][0]
    expect(update.customProviders).toHaveLength(2)
    expect(update.customProviders[0]).toMatchObject({
      id: 'custom-1',
      name: 'My Relay',
      type: ModelProviderType.Claude,
    })
    const created = update.customProviders[1]
    expect(created).toMatchObject({ name: 'Example Relay', type: ModelProviderType.OpenAI, directoryListingId: '1' })
    expect(created.id).toMatch(/^custom-provider-/)
    expect(update.providers['custom-1']).toMatchObject({
      apiKey: 'sk-my-secret',
      apiHost: 'https://api.relay.example.com/custom/chat',
      apiPath: '/custom/chat',
      models: [{ modelId: 'my-model', type: 'chat' }],
    })
    expect(update.providers[created.id]).toMatchObject({
      apiHost: 'https://api.relay.example.com',
      apiPath: '/v1/chat/completions',
      apiKey: '',
    })
    expect(update.providers[created.id].models).toHaveLength(3)
    expect(mocks.toast).toHaveBeenCalledWith('Provider imported. Enter the API key for the new addresses.')
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: '/settings/provider/$providerId',
      params: { providerId: created.id },
    })
  })

  it('hides the prompt while the API host input is ahead of the debounced value', async () => {
    vi.useFakeTimers()
    mocks.fetchProviderDirectoryMatch.mockResolvedValue(siteDetail)

    const view = renderHint({ providerId: 'custom-1', apiHost: 'https://api.relay.example.com/v1' })
    await flushDebounceAndQueries()
    expect(screen.getByText('Matched Example Relay in provider directory')).toBeTruthy()

    act(() => {
      view.rerenderHint({ providerId: 'custom-1', apiHost: 'https://api.relay.example.com/custom' })
    })
    expect(screen.queryByText('Matched Example Relay in provider directory')).toBeNull()
  })

  it('stays silent when the match endpoint returns 404', async () => {
    vi.useFakeTimers()
    mocks.fetchProviderDirectoryMatch.mockRejectedValue(new Error('Provider directory request failed with status 404'))

    renderHint({ providerId: 'custom-1', apiHost: 'https://api.relay.example.com/v1' })
    await flushDebounceAndQueries()

    expect(screen.queryByText('Matched Example Relay in provider directory')).toBeNull()
    expect(mocks.toast).not.toHaveBeenCalled()
  })

  it('surfaces the error message when applying the match fails', async () => {
    vi.useFakeTimers()
    mocks.fetchProviderDirectoryMatch.mockResolvedValue(siteDetail)
    mocks.setSettings.mockImplementationOnce(() => {
      throw new Error('Settings write failed')
    })

    renderHint({ providerId: 'custom-1', apiHost: 'https://api.relay.example.com/v1' })
    await flushDebounceAndQueries()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Auto-fill & import' }))
      await Promise.resolve()
    })

    expect(mocks.toast).toHaveBeenCalledWith('Settings write failed')
    expect(mocks.navigate).not.toHaveBeenCalled()
  })

  it('hides when already linked, dismissed, in store review, or using local/IP hosts', async () => {
    vi.useFakeTimers()
    mocks.fetchProviderDirectoryMatch.mockResolvedValue(siteDetail)

    renderHint({ providerId: 'custom-1', apiHost: 'http://127.0.0.1:8080' })
    await flushDebounceAndQueries()
    expect(mocks.fetchProviderDirectoryMatch).not.toHaveBeenCalled()
    cleanup()

    renderHint({ providerId: 'custom-1', apiHost: 'https://api.relay.example.com', directoryListingId: '1' })
    await flushDebounceAndQueries()
    expect(screen.queryByText('Matched Example Relay in provider directory')).toBeNull()
    cleanup()

    mocks.hideForStoreReview = true
    mocks.fetchProviderDirectoryMatch.mockClear()
    renderHint({ providerId: 'custom-1', apiHost: 'https://api.relay.example.com' })
    await flushDebounceAndQueries()
    expect(mocks.fetchProviderDirectoryMatch).not.toHaveBeenCalled()
    expect(screen.queryByText('Matched Example Relay in provider directory')).toBeNull()
    cleanup()

    mocks.hideForStoreReview = false
    renderHint({ providerId: 'custom-1', apiHost: 'https://api.relay.example.com' })
    await flushDebounceAndQueries()
    expect(screen.getByText('Matched Example Relay in provider directory')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText('Matched Example Relay in provider directory')).toBeNull()
  })
})
