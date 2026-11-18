// @vitest-environment jsdom
import { MantineProvider } from '@mantine/core'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createInstance } from 'i18next'
import type { ReactNode } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DeepSeekImportControls } from './DeepSeekImportControls'

const mocks = vi.hoisted(() => ({
  inspect: vi.fn(),
  import: vi.fn(),
  navigate: vi.fn(),
  switchSession: vi.fn(),
  archive: vi.fn(),
  track: vi.fn(),
  platform: { type: 'desktop' },
}))
vi.mock('@/analytics/deepseek-import', () => ({ trackDeepSeekImportClick: mocks.track }))
vi.mock('@chatbox/core/importers/deepseek', async (original) => ({
  ...(await original<typeof import('@chatbox/core/importers/deepseek')>()),
  inspectDeepSeekArchive: mocks.inspect,
}))
vi.mock('@/platform', () => ({ default: mocks.platform }))
vi.mock('@/app/renderer-application', () => ({
  rendererApplication: {
    sessions: { archiveSessions: mocks.archive },
    sessionHooks: { useSessionFolders: () => ({ folders: [{ id: 'existing', name: 'My notes' }] }) },
  },
}))
vi.mock('@/app/renderer-backup', () => ({
  rendererBackupService: {
    subscribe: () => () => {},
    getSnapshot: () => null,
    importDeepSeek: mocks.import,
  },
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => mocks.navigate }))
vi.mock('@/stores/session/crud', () => ({ switchCurrentSession: mocks.switchSession }))
vi.mock('./BackupDialog', () => ({
  BackupDialog: ({ opened, children, footer }: { opened: boolean; children: ReactNode; footer: ReactNode }) =>
    opened ? (
      <div role="dialog">
        {children}
        {footer}
      </div>
    ) : null,
}))
beforeEach(() => {
  vi.clearAllMocks()
  mocks.platform.type = 'desktop'
  mocks.archive.mockResolvedValue(undefined)
  HTMLElement.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })),
  })
  mocks.inspect.mockResolvedValue(2)
  mocks.import.mockResolvedValue({
    total: 2,
    processed: 2,
    importedSessions: 1,
    importedMessages: 4,
    skippedSessions: 1,
    importedImages: 0,
    issueCount: 1,
    issues: [{ session: 'Broken chat', code: 'skipped-session' }],
    cancelled: false,
    firstSessionId: 'local-session',
    importedConversations: [{ id: 'local-session', name: 'Imported chat' }],
    refreshPending: true,
    cleanupPending: true,
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
async function show() {
  const i18n = createInstance()
  await i18n.init({ lng: 'en', resources: { en: { translation: {} } }, interpolation: { escapeValue: false } })
  const view = render(
    <I18nextProvider i18n={i18n}>
      <MantineProvider>
        <DeepSeekImportControls />
      </MantineProvider>
    </I18nextProvider>
  )
  fireEvent.click(screen.getByRole('button', { name: 'Import from DeepSeek' }))
  return view
}
it('previews a ZIP, imports it and displays partial results before opening the imported conversation', async () => {
  const view = await show(),
    file = new File(['zip'], 'deepseek.zip', { type: 'application/zip' })
  const input = view.container.querySelector('input[type="file"]')
  expect(input).not.toBeNull()
  fireEvent.change(input!, { target: { files: [file] } })
  await screen.findByText(/Found 2 conversations/)
  fireEvent.click(screen.getByRole('button', { name: 'Start import' }))
  const summary = await screen.findByRole('group', { name: 'Import summary' })
  expect(within(summary).getByText('4')).toBeTruthy()
  expect(within(summary).getByText('Messages')).toBeTruthy()
  expect(screen.getByText('Restart Chatbox to refresh the imported data.')).toBeTruthy()
  expect(
    screen.getByText('Some temporary files could not be removed. Chatbox will try again on the next start.')
  ).toBeTruthy()
  expect(mocks.import).toHaveBeenCalledWith(file, 'Reply did not complete.', undefined)
  fireEvent.click(screen.getByRole('button', { name: 'Open imported conversation' }))
  expect(mocks.switchSession).toHaveBeenCalledWith('local-session')
  expect(mocks.navigate).not.toHaveBeenCalled()
})
it('passes a pasted signed link unchanged and clears it after starting', async () => {
  await show()
  const url = 'https://example.com/export.zip?Signature=a%2Bb%3D&Expires=123'
  fireEvent.change(screen.getByLabelText('Download link'), { target: { value: ` ${url} ` } })
  fireEvent.click(screen.getByRole('button', { name: 'Download and import' }))
  await waitFor(() => expect(mocks.import).toHaveBeenCalledWith(url, 'Reply did not complete.', undefined))
  await screen.findByRole('group', { name: 'Import summary' })
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Done' }))
  fireEvent.click(screen.getByRole('button', { name: 'Import from DeepSeek' }))
  expect(screen.getByLabelText('Download link')).toHaveProperty('value', '')
})

it.each([
  [0, 'Import failed'],
  [1, 'Import incomplete'],
] as const)(
  'reports an archive failure after %i imported conversations without claiming completion',
  async (importedSessions, title) => {
    mocks.import.mockResolvedValueOnce({
      total: 2,
      processed: importedSessions,
      importedSessions,
      importedMessages: importedSessions * 2,
      importedImages: 0,
      skippedSessions: 0,
      issueCount: 0,
      issues: [],
      cancelled: false,
      error: 'Transaction timed out due to inactivity.',
    })
    await show()
    fireEvent.change(screen.getByLabelText('Download link'), { target: { value: 'https://example.com/export.zip' } })
    fireEvent.click(screen.getByRole('button', { name: 'Download and import' }))
    await screen.findByText(title)
    expect(screen.queryByText('Import completed')).toBeNull()
  }
)

it('explains why a DeepSeek share link cannot be imported without starting a download', async () => {
  await show()
  const url = 'https://chat.deepseek.com/share/6eqqmujvn1tqt02zyx'
  fireEvent.change(screen.getByLabelText('Download link'), { target: { value: url } })
  fireEvent.click(screen.getByRole('button', { name: 'Download and import' }))
  await screen.findByText(
    'This is a link to a shared conversation. Export all your data from DeepSeek and paste the ZIP download link instead.'
  )
  expect(mocks.import).not.toHaveBeenCalled()
  expect(screen.getByLabelText('Download link')).toHaveProperty('value', url)
})

it('offers an optional default import folder and existing folders', async () => {
  await show()
  const checkbox = screen.getByLabelText('Import into a folder')
  expect(checkbox).not.toHaveProperty('checked', true)
  fireEvent.click(checkbox)
  expect(screen.getByLabelText('Import folder', { selector: 'input' })).toHaveProperty('value', 'DeepSeek imports')
  fireEvent.click(screen.getByLabelText('Import folder', { selector: 'input' }))
  fireEvent.click(await screen.findByRole('option', { name: 'My notes' }))
  fireEvent.change(screen.getByLabelText('Download link'), { target: { value: 'https://example.com/export.zip' } })
  fireEvent.click(screen.getByRole('button', { name: 'Download and import' }))
  await waitFor(() =>
    expect(mocks.import).toHaveBeenCalledWith(expect.any(String), 'Reply did not complete.', { id: 'existing' })
  )
})

it('lists only this import and archives selected conversations through the session service', async () => {
  await show()
  fireEvent.change(screen.getByLabelText('Download link'), { target: { value: 'https://example.com/export.zip' } })
  fireEvent.click(screen.getByRole('button', { name: 'Download and import' }))
  await screen.findByRole('group', { name: 'Import summary' })
  expect(screen.getByText('Review imported conversations')).toBeTruthy()
  fireEvent.click(screen.getByLabelText('Select Imported chat'))
  fireEvent.click(screen.getByRole('button', { name: 'Archive selected (1)' }))
  await waitFor(() => expect(mocks.archive).toHaveBeenCalledWith(['local-session']))
  await screen.findByText('Archived')
  expect(screen.queryByRole('button', { name: 'Open imported conversation' })).toBeNull()
})

it('shows foreground guidance only in the mobile app', async () => {
  mocks.platform.type = 'mobile'
  await show()
  expect(screen.getByText('Importing does not change your existing conversations.')).toBeTruthy()
  expect(
    screen.getByText(
      'Keep Chatbox in the foreground and your screen on during import. Large imports may fail if the app goes into the background or the screen turns off.'
    )
  ).toBeTruthy()
})

it('tracks opening the importer and choosing ZIP even when no file is selected', async () => {
  await show()
  expect(mocks.track).toHaveBeenCalledExactlyOnceWith({ content: 'deepseek_import' })
  fireEvent.click(screen.getByRole('button', { name: 'Select ZIP file' }))
  expect(mocks.track.mock.calls).toEqual([[{ content: 'deepseek_import' }], [{ content: 'deepseek_import_zip' }]])
  expect(mocks.import).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(mocks.track).toHaveBeenCalledTimes(2)
})

it('previews a dropped ZIP without starting an import', async () => {
  await show()
  const file = new File(['zip'], 'dropped-export.zip', { type: 'application/zip' })
  fireEvent.drop(screen.getByRole('region', { name: 'ZIP file' }), { dataTransfer: { files: [file] } })
  await screen.findByText('dropped-export.zip')
  expect(mocks.inspect).toHaveBeenCalledWith(file, expect.any(AbortSignal))
  expect(mocks.import).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Start import' })).toBeTruthy()
})
