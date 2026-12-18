// @vitest-environment jsdom

import { MantineProvider } from '@mantine/core'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { StoreReviewContext } from '@/hooks/useStoreReview'
import { AddProviderModal } from './AddProviderModal'

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/stores/settingsStore', () => ({
  useSettingsStore: (selector: (state: unknown) => unknown) => selector({ customProviders: [], setSettings: vi.fn() }),
}))
vi.mock('@/platform', () => ({ default: {} }))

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

afterEach(cleanup)

function renderModal(hideForStoreReview: boolean) {
  render(
    <MantineProvider>
      <StoreReviewContext.Provider value={hideForStoreReview}>
        <AddProviderModal opened onClose={vi.fn()} />
      </StoreReviewContext.Provider>
    </MantineProvider>
  )
}

describe('AddProviderModal provider directory entry', () => {
  it('hides the directory entry while the directory listing is unavailable', () => {
    renderModal(false)
    expect(screen.queryByText('Browse provider directory')).toBeNull()
    expect(screen.getByText('Name')).toBeTruthy()
  })

  it('hides the directory entry during store review', () => {
    renderModal(true)
    expect(screen.queryByText('Browse provider directory')).toBeNull()
    expect(screen.getByText('Name')).toBeTruthy()
  })
})
