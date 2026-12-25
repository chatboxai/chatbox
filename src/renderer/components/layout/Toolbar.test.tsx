// @vitest-environment jsdom
import { MantineProvider } from '@mantine/core'
import { fireEvent, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { render } from '@/test-utils'
import { SessionMenu } from './Toolbar'

const mocks = vi.hoisted(() => ({ small: true, setSearchDialogScope: vi.fn() }))
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('@/hooks/useScreenChange', () => ({
  useIsLargeScreen: () => !mocks.small,
  useIsSmallScreen: () => mocks.small,
}))
vi.mock('@/stores/uiStore', () => ({
  useUIStore: (select: (state: typeof mocks) => unknown) => select(mocks),
}))
vi.mock('@/app/renderer-application', () => ({
  rendererApplication: { sessionHooks: { useSessionThreads: () => ({ threads: [] }) } },
}))
vi.mock('@/stores/session/agent-mode', () => ({ useSessionAgentMode: () => ({ value: 'off' }) }))
vi.mock('@/stores/session/crud', () => ({
  subscribeSessionCopies: () => () => {},
  isSessionCopyInFlight: () => false,
}))
vi.mock('@/stores/session/export', () => ({}))
vi.mock('@/stores/toastActions', () => ({}))
vi.mock('../session/SessionSidePanel', () => ({}))

afterEach(() => {
  vi.unstubAllGlobals()
})

test.each([true, false])('opens only current conversation search from the menu on small screen = %s', async (small) => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  )
  mocks.small = small
  mocks.setSearchDialogScope.mockClear()
  render(
    <MantineProvider>
      <SessionMenu session={{ id: 's', name: 'Chat', type: 'chat' }} onEditSettings={small ? vi.fn() : undefined}>
        <button type="button">Open menu</button>
      </SessionMenu>
    </MantineProvider>
  )
  expect(screen.queryByText('Search in Conversation')).toBeNull()
  fireEvent.click(screen.getByText('Open menu'))
  const item = await screen.findByText('Search in Conversation')
  const button = item.closest('button')
  expect(button).toBeTruthy()
  expect(button?.querySelector('svg')).toBeNull()
  if (small) {
    for (const label of [
      'Conversation Settings',
      'Search in Conversation',
      'Thread History',
      'Delete Current Session',
    ]) {
      expect(screen.getByText(label).closest('button')?.classList.contains('text-center')).toBe(true)
    }
  }
  fireEvent.click(item)
  expect(mocks.setSearchDialogScope).toHaveBeenCalledExactlyOnceWith('current-session')
})
