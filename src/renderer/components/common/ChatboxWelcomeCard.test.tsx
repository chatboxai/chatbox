// @vitest-environment jsdom
import { MantineProvider } from '@mantine/core'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { HomeWelcomeCardMode } from '@/utils/homeWelcomeCard'
import { ChatboxWelcomeCard } from './ChatboxWelcomeCard'

const { navigateToSettings } = vi.hoisted(() => ({ navigateToSettings: vi.fn() }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/modals/settings-navigation', () => ({ navigateToSettings }))
vi.mock('@/stores/settingsStore', () => ({ useLanguage: () => 'en' }))
vi.mock('@/analytics/jk', () => ({ trackJkClickEvent: vi.fn() }))
vi.mock('@/packages/openLinkWithAuth', () => ({ openLinkWithAuth: vi.fn() }))
vi.mock('@/packages/remote', () => ({ buildChatboxUrl: vi.fn() }))

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  })),
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

it('shows the model provider setup action', () => {
  render(
    <MantineProvider>
      <ChatboxWelcomeCard mode={'provider-setup' satisfies HomeWelcomeCardMode} pageName="home" />
    </MantineProvider>
  )

  expect(screen.getByText('Welcome to Chatbox!')).toBeTruthy()
  expect(screen.getByText('Configure a model provider to start using Chatbox.')).toBeTruthy()
  expect(screen.queryByText(/Chatbox AI/)).toBeNull()
  expect(screen.queryByText(/license|plan/i)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Add provider' }))
  expect(navigateToSettings).toHaveBeenCalledWith('provider')
  expect(screen.getAllByRole('button')).toHaveLength(1)
})

it('shows the login and provider choices', () => {
  render(
    <MantineProvider>
      <ChatboxWelcomeCard mode="login" pageName="home" />
    </MantineProvider>
  )

  expect(screen.getByRole('button', { name: 'Login Chatbox AI' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Other options' }))
  expect(navigateToSettings).toHaveBeenCalledWith('provider')
})
