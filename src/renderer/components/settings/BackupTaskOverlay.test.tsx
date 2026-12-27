// @vitest-environment jsdom
import { MantineProvider } from '@mantine/core'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RendererBackupSnapshot } from '@/app/renderer-backup'
import { BackupTaskOverlay } from './BackupTaskOverlay'

const mocks = vi.hoisted(() => ({
  track: vi.fn(),
  cancel: vi.fn(),
  state: null as RendererBackupSnapshot | null,
  listeners: new Set<() => void>(),
}))
vi.mock('@/analytics/deepseek-import', () => ({ trackDeepSeekImportClick: mocks.track }))
vi.mock('@/app/renderer-backup', () => ({
  rendererBackupService: {
    getSnapshot: () => mocks.state,
    subscribe: (listener: () => void) => {
      mocks.listeners.add(listener)
      return () => {
        mocks.listeners.delete(listener)
      }
    },
    cancel: mocks.cancel,
  },
}))
vi.mock('@/hooks/useBackupNavigationGuard', () => ({ useBackupNavigationGuard: () => vi.fn() }))
vi.mock('@/platform', () => ({ default: {} }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./BackupDialog', () => ({
  BackupDialog: ({ children, footer }: { children: ReactNode; footer: ReactNode }) => (
    <div>
      {children}
      {footer}
    </div>
  ),
}))
beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })),
  })
  mocks.state = {
    operation: 'deepseek',
    cancelling: false,
    deepSeekSource: 'zip',
    progress: { phase: 'preparing', records: 0, messages: 0, resources: 0, bytes: 0 },
  }
  mocks.cancel.mockImplementation(() => {
    if (mocks.state) mocks.state = { ...mocks.state, cancelling: true }
    for (const listener of mocks.listeners) listener()
  })
})
afterEach(cleanup)
it.each(['zip', 'link'] as const)('tracks a single in-progress %s cancellation', (source) => {
  mocks.state = { ...mocks.state!, deepSeekSource: source }
  render(
    <MantineProvider>
      <BackupTaskOverlay />
    </MantineProvider>
  )
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(mocks.track).toHaveBeenCalledExactlyOnceWith({ content: 'deepseek_import_cancel', type: source })
  expect(mocks.cancel).toHaveBeenCalledTimes(1)
})
it('keeps ordinary backup cancellation out of DeepSeek analytics', () => {
  mocks.state = { ...mocks.state!, operation: 'export', deepSeekSource: undefined }
  render(
    <MantineProvider>
      <BackupTaskOverlay />
    </MantineProvider>
  )
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(mocks.track).not.toHaveBeenCalled()
  expect(mocks.cancel).toHaveBeenCalledTimes(1)
})

it('shows the fraction of completed conversations as actual progress', () => {
  mocks.state = {
    ...mocks.state!,
    deepSeek: {
      phase: 'importing',
      total: 400,
      processed: 130,
      importedSessions: 130,
      extractedFiles: 400,
      extractedBytes: 1024,
    },
  }
  render(
    <MantineProvider>
      <BackupTaskOverlay />
    </MantineProvider>
  )
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('32.5')
})
