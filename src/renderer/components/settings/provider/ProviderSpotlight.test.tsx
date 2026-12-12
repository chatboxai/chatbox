// @vitest-environment jsdom

import { MantineProvider } from '@mantine/core'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const device = vi.hoisted(() => ({ type: 'mobile', small: false }))

vi.mock('@/platform', () => ({
  default: {
    get type() {
      return device.type
    },
  },
}))
vi.mock('@/hooks/useScreenChange', () => ({ useIsSmallScreen: () => device.small }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@mantine/spotlight', () => ({
  createSpotlight: () => [{}, { close: vi.fn() }],
  useSpotlight: () => ({ opened: true }),
  Spotlight: () => <div data-testid="desktop-picker" />,
}))
vi.mock('vaul', () => {
  const Root = ({ children }: { children: ReactNode }) => <div data-testid="mobile-picker">{children}</div>
  const Container = ({ children }: { children?: ReactNode }) => <div>{children}</div>
  return { Drawer: { Root, Portal: Container, Overlay: Container, Content: Container, Handle: Container } }
})

import ProviderSpotlight from './ProviderSpotlight'

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  })
})

afterEach(() => {
  cleanup()
  device.type = 'mobile'
  device.small = false
})

test('uses the touch scrollable picker on a wide mobile screen', () => {
  const onAddCustomProvider = vi.fn()
  render(
    <MantineProvider>
      <ProviderSpotlight
        allSystemProviders={[]}
        onSelectProvider={vi.fn()}
        onAddCustomProvider={onAddCustomProvider}
        onImportProvider={vi.fn()}
        isImporting={false}
      />
    </MantineProvider>
  )

  expect(screen.getByTestId('mobile-picker')).toBeTruthy()
  const addCustom = screen.getByText('Add Custom Provider')
  expect(addCustom.closest('.overflow-y-auto')).toBeTruthy()
  fireEvent.click(addCustom)
  expect(onAddCustomProvider).toHaveBeenCalledOnce()
})

test('keeps the desktop picker on a wide desktop screen', () => {
  device.type = 'desktop'
  render(
    <MantineProvider>
      <ProviderSpotlight
        allSystemProviders={[]}
        onSelectProvider={vi.fn()}
        onAddCustomProvider={vi.fn()}
        onImportProvider={vi.fn()}
        isImporting={false}
      />
    </MantineProvider>
  )
  expect(screen.getByTestId('desktop-picker')).toBeTruthy()
})
