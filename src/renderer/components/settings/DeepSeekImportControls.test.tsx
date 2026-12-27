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
function importResult(importedConversations = [{ id: 'local-session', name: 'Imported chat' }]) {
  return {
    total: importedConversations.length + 1,
    processed: importedConversations.length + 1,
    importedSessions: importedConversations.length,
    importedMessages: importedConversations.length * 4,
    skippedSessions: 1,
    importedImages: 0,
    issueCount: 1,
    issues: [{ session: 'Broken chat', code: 'skipped-session' }],
    cancelled: false,
    firstSessionId: importedConversations[0]?.id,
    importedConversations,
    refreshPending: true,
    cleanupPending: true,
  }
}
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
  mocks.import.mockResolvedValue(importResult())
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
  if (!input) throw new Error('ZIP file input not found')
  fireEvent.change(input, { target: { files: [file] } })
  await screen.findByText(/Found 2 conversations/)
  fireEvent.click(screen.getByRole('button', { name: 'Start import' }))
  const summary = await screen.findByRole('group', { name: 'Import summary' })
  expect(within(summary).getByText('4')).toBeTruthy()
  expect(within(summary).getByText('Messages')).toBeTruthy()
  expect(screen.getByText('Restart Chatbox to refresh the imported data.')).toBeTruthy()
  expect(
    screen.getByText('Some temporary files could not be removed. Chatbox will try again on the next start.')
  ).toBeTruthy()
  expect(mocks.import).toHaveBeenCalledWith(file, 'Reply did not complete.', undefined, 2)
  expect(screen.getByLabelText('Select Imported chat')).toHaveProperty('checked', true)
  expect(screen.getByLabelText('Select all')).toHaveProperty('checked', true)
  expect(screen.queryByRole('button', { name: 'Done' })).toBeNull()
  expect(screen.queryByRole('button', { name: /Archive selected/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Keep selected conversations (1)' }))
  await waitFor(() => expect(mocks.switchSession).toHaveBeenCalledWith('local-session'))
  expect(mocks.archive).not.toHaveBeenCalled()
  expect(mocks.navigate).not.toHaveBeenCalled()
})
it('passes a pasted signed link unchanged and clears it after starting', async () => {
  await show()
  const url = 'https://example.com/export.zip?Signature=a%2Bb%3D&Expires=123'
  fireEvent.change(screen.getByLabelText('Download link'), { target: { value: ` ${url} ` } })
  fireEvent.click(screen.getByRole('button', { name: 'Download and import' }))
  await waitFor(() => expect(mocks.import).toHaveBeenCalledWith(url, 'Reply did not complete.', undefined, undefined))
  await screen.findByRole('group', { name: 'Import summary' })
  fireEvent.click(screen.getByRole('button', { name: 'Keep selected conversations (1)' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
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
      importedConversations: importedSessions > 0 ? [{ id: 'local-session', name: 'Imported chat' }] : [],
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
    expect(mocks.import).toHaveBeenCalledWith(
      expect.any(String),
      'Reply did not complete.',
      { id: 'existing' },
      undefined
    )
  )
})

async function importFromLink() {
  await show()
  fireEvent.change(screen.getByLabelText('Download link'), { target: { value: 'https://example.com/export.zip' } })
  fireEvent.click(screen.getByRole('button', { name: 'Download and import' }))
  await screen.findByRole('group', { name: 'Import summary' })
}

it('archives unchecked conversations on confirmation and opens the first retained conversation', async () => {
  mocks.import.mockResolvedValueOnce(
    importResult([
      { id: 'first', name: 'First chat' },
      { id: 'second', name: 'Second chat' },
      { id: 'third', name: 'Third chat' },
    ])
  )
  await importFromLink()
  expect(screen.getByText('Review imported conversations')).toBeTruthy()
  expect(screen.getByText('Uncheck conversations to archive them.')).toBeTruthy()
  fireEvent.click(screen.getByLabelText('Select First chat'))
  expect(screen.getByLabelText('Select all')).toHaveProperty('indeterminate', true)
  expect(mocks.archive).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Keep selected conversations (2)' }))
  await waitFor(() => expect(mocks.archive).toHaveBeenCalledExactlyOnceWith(['first']))
  await waitFor(() => expect(mocks.switchSession).toHaveBeenCalledExactlyOnceWith('second'))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('archives all imported conversations and closes without navigating when none are retained', async () => {
  await importFromLink()
  fireEvent.click(screen.getByLabelText('Select all'))
  fireEvent.click(screen.getByRole('button', { name: 'Keep selected conversations (0)' }))
  await waitFor(() => expect(mocks.archive).toHaveBeenCalledExactlyOnceWith(['local-session']))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(mocks.switchSession).not.toHaveBeenCalled()
})

it('preserves selections and allows retrying if archiving fails', async () => {
  mocks.archive.mockRejectedValueOnce(new Error('write failed'))
  await importFromLink()
  fireEvent.click(screen.getByLabelText('Select Imported chat'))
  fireEvent.click(screen.getByRole('button', { name: 'Keep selected conversations (0)' }))
  await screen.findByText('Failed to archive conversations. Please try again.')
  expect(screen.getByLabelText('Select Imported chat')).toHaveProperty('checked', false)
  expect(mocks.switchSession).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Keep selected conversations (0)' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(mocks.archive).toHaveBeenCalledTimes(2)
})

it('keeps selections across review pages and waits for archiving before navigating', async () => {
  let finishArchive: () => void = () => {}
  mocks.archive.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finishArchive = resolve
    })
  )
  mocks.import.mockResolvedValueOnce(
    importResult(Array.from({ length: 51 }, (_, index) => ({ id: `chat-${index}`, name: `Chat ${index}` })))
  )
  await importFromLink()
  fireEvent.click(screen.getByLabelText('Select Chat 0'))
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
  expect(screen.getByLabelText('Select Chat 50')).toHaveProperty('checked', true)
  fireEvent.click(screen.getByLabelText('Select Chat 50'))
  fireEvent.click(screen.getByRole('button', { name: 'Keep selected conversations (49)' }))
  await waitFor(() => expect(mocks.archive).toHaveBeenCalledExactlyOnceWith(['chat-0', 'chat-50']))
  expect(screen.getByLabelText('Select Chat 50')).toHaveProperty('disabled', true)
  expect(mocks.switchSession).not.toHaveBeenCalled()
  finishArchive()
  await waitFor(() => expect(mocks.switchSession).toHaveBeenCalledExactlyOnceWith('chat-1'))
})

it('offers only ZIP selection on the web, where the export host blocks cross-origin downloads', async () => {
  mocks.platform.type = 'web'
  await show()
  expect(screen.getByText('Import a DeepSeek ZIP file.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Select ZIP file' })).toBeTruthy()
  expect(screen.queryByLabelText('Download link')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Download and import' })).toBeNull()
  expect(screen.queryByText('or')).toBeNull()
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
