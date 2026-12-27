// @vitest-environment jsdom
import { MantineProvider } from '@mantine/core'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createInstance } from 'i18next'
import type { ReactNode } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BackupControls } from './BackupControls'

const backup = vi.hoisted(() => ({
  export: vi.fn(),
  import: vi.fn(),
  listSessions: vi.fn(),
  preview: vi.fn(),
  getGeneratingSessionIds: vi.fn(),
  getConversationNames: vi.fn(),
}))
vi.mock('@/app/renderer-backup', () => ({ rendererBackupService: backup }))
vi.mock('@chatbox/core/backup-import', () => ({ inspectBackup: backup.preview }))
vi.mock('./BackupDialog', () => ({
  BackupDialog: ({
    opened,
    children,
    title,
    footer,
  }: {
    opened: boolean
    children: ReactNode
    title: string
    footer?: ReactNode
  }) =>
    opened ? (
      <div role="dialog" aria-label={title}>
        {children}
        {footer}
      </div>
    ) : null,
}))

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })),
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
beforeEach(() => {
  vi.clearAllMocks()
  backup.getGeneratingSessionIds.mockReturnValue([])
  backup.getConversationNames.mockImplementation(async (ids: string[]) =>
    ids.map((id) => (id === 'b' ? 'Beta' : 'Alpha'))
  )
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  backup.export.mockResolvedValue({ cleanupPending: false, complete: { counts: { warning: 0 } } })
  backup.import.mockResolvedValue({ cleanupPending: false, complete: { counts: { warning: 0 } } })
  backup.listSessions.mockResolvedValue({
    sessions: [
      { id: 'a', name: 'Alpha' },
      { id: 'b', name: 'Beta' },
    ],
    next: null,
    total: 2,
  })
  backup.preview.mockResolvedValue({
    formatVersion: 3,
    selection: { sessions: true, settings: true, copilots: false, credentials: false },
  })
})

async function show() {
  const i18n = createInstance()
  await i18n.init({ lng: 'en', resources: { en: { translation: {} } }, interpolation: { escapeValue: false } })
  render(
    <I18nextProvider i18n={i18n}>
      <MantineProvider>
        <BackupControls />
      </MantineProvider>
    </I18nextProvider>
  )
}

async function exportFromSettings() {
  await show()
  fireEvent.click(screen.getByRole('button', { name: 'Export Data' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Export Data' }))
  await dialog.findByRole('checkbox', { name: 'Alpha' })
  fireEvent.click(dialog.getByRole('button', { name: 'Export Data' }))
}

async function prepareShare(
  canShare: (data: { files: File[] }) => boolean,
  share = vi.fn(),
  createObjectURL = () => 'blob:backup'
) {
  const probe = vi.fn(canShare)
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { canShare: probe, share }))
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL: vi.fn() }))
  const blob = new Blob(['backup'], { type: 'application/zip' })
  backup.export.mockResolvedValue({
    complete: { counts: { warning: 0 } },
    pendingDownload: { filename: 'chatbox-backup.zip', blob },
  })
  await exportFromSettings()
  await screen.findByRole('button', { name: 'Done' })
  return { probe, share, blob }
}

it('shares the exact backup file only on a user click and keeps the download available', async () => {
  const { probe, share, blob } = await prepareShare(() => true)
  const button = screen.getByRole('button', { name: 'Save / Share' })
  expect(share).not.toHaveBeenCalled()
  expect(probe).toHaveBeenCalledWith({ files: [expect.any(File)] })
  fireEvent.click(button)
  const file = share.mock.calls[0][0].files[0]
  expect(file).toBe(probe.mock.calls[0][0].files[0])
  expect(file).toMatchObject({ name: 'chatbox-backup.zip', type: blob.type, size: blob.size })
  expect(
    await screen.findByText('The share sheet has closed. Check that you saved a copy of your backup.')
  ).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Download' })).toBeTruthy()
})

it.each(['rejected', 'throws'])('keeps a working download when file sharing is %s', async (mode) => {
  const { share } = await prepareShare(() => {
    if (mode === 'throws') throw new TypeError('Unsupported files')
    return false
  })
  expect(screen.queryByRole('button', { name: 'Save / Share' })).toBeNull()
  expect(screen.getByRole('link', { name: 'Download' }).getAttribute('href')).toBe('blob:backup')
  expect(share).not.toHaveBeenCalled()
})

it('allows retry after a cancellation or share error without regenerating the backup', async () => {
  const share = vi
    .fn()
    .mockRejectedValueOnce(new DOMException('Cancelled', 'AbortError'))
    .mockRejectedValueOnce(new DOMException('Denied', 'NotAllowedError'))
    .mockResolvedValueOnce(undefined)
  await prepareShare(() => true, share)
  const button = screen.getByRole('button', { name: 'Save / Share' })
  fireEvent.click(button)
  expect(button).toHaveProperty('disabled', true)
  await waitFor(() => expect(button).toHaveProperty('disabled', false))
  expect(screen.queryByText('Share failed')).toBeNull()
  fireEvent.click(button)
  expect(await screen.findByText('Share failed')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Download' })).toBeTruthy()
  fireEvent.click(button)
  await waitFor(() => expect(button).toHaveProperty('disabled', false))
  expect(screen.queryByText('Share failed')).toBeNull()
  expect(backup.export).toHaveBeenCalledOnce()
})

it('still offers system sharing if the browser cannot create a download URL', async () => {
  const { share } = await prepareShare(
    () => true,
    vi.fn(),
    () => {
      throw new Error('URL unavailable')
    }
  )
  expect(screen.queryByRole('link', { name: 'Download' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Save / Share' }))
  expect(share).toHaveBeenCalledOnce()
  await screen.findByText('The share sheet has closed. Check that you saved a copy of your backup.')
})

it('offers a fresh download click for an in-memory backup and releases its URL when dismissed', async () => {
  const blob = new Blob(['backup'], { type: 'application/zip' })
  const createObjectURL = vi.fn(() => 'blob:backup')
  const revokeObjectURL = vi.fn()
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }))
  backup.export.mockResolvedValue({
    complete: { counts: { warning: 0 } },
    pendingDownload: { filename: 'chatbox-backup.zip', blob },
  })
  await exportFromSettings()
  const link = await screen.findByRole('link', { name: 'Download' })
  expect(link.getAttribute('href')).toBe('blob:backup')
  expect(link.getAttribute('download')).toBe('chatbox-backup.zip')
  expect(screen.getByText('Backup ready to download')).toBeTruthy()
  expect(createObjectURL).toHaveBeenCalledExactlyOnceWith(blob)
  expect(revokeObjectURL).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Done' }))
  expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:backup')
})

it('keeps the cleanup warning alongside a pending backup download', async () => {
  vi.stubGlobal(
    'URL',
    Object.assign(class extends URL {}, { createObjectURL: () => 'blob:backup', revokeObjectURL: vi.fn() })
  )
  backup.export.mockResolvedValue({
    complete: { counts: { warning: 0 } },
    cleanupPending: true,
    pendingDownload: { filename: 'backup.zip', blob: new Blob(['backup']) },
  })
  await exportFromSettings()
  expect(await screen.findByText('Backup ready to download')).toBeTruthy()
  expect(screen.getByText(/Temporary files will be cleaned up on the next start/)).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Download' })).toBeTruthy()
})

it('shows a closable export error when creating the download URL fails', async () => {
  vi.stubGlobal(
    'URL',
    Object.assign(class extends URL {}, {
      createObjectURL: () => {
        throw new DOMException('Download URL unavailable', 'NotSupportedError')
      },
      revokeObjectURL: vi.fn(),
    })
  )
  backup.export.mockResolvedValue({
    complete: { counts: { warning: 0 } },
    pendingDownload: { filename: 'backup.zip', blob: new Blob(['backup']) },
  })
  await exportFromSettings()
  expect(await screen.findByText('Export failed')).toBeTruthy()
  expect(screen.getByRole('alert').textContent).toContain('Download URL unavailable')
  fireEvent.click(screen.getByRole('button', { name: 'Done' }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps all conversations selected across pages and search while excluding individual conversations', async () => {
  backup.listSessions.mockImplementation(async (cursor: number | null, query: string) => {
    const all = [
      { id: 'a', name: 'Alpha' },
      { id: 'b', name: 'Beta' },
      { id: 'c', name: 'Gamma' },
    ]
    return {
      sessions: query
        ? all.filter((item) => item.name.includes(query))
        : cursor === null
          ? all.slice(0, 2)
          : all.slice(2),
      next: !query && cursor === null ? 2 : null,
      total: 3,
    }
  })
  await show()
  fireEvent.click(screen.getByRole('button', { name: 'Export Data' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Export Data' }))
  const search = dialog.getByRole('textbox', { name: 'Search conversations' })
  expect((await dialog.findByRole('checkbox', { name: 'Alpha' })).getAttribute('aria-checked')).toBe('true')
  expect(dialog.getByText('3 / 3 conversations selected')).toBeTruthy()
  fireEvent.click(dialog.getByRole('checkbox', { name: 'Beta' }))
  fireEvent.click(dialog.getByRole('button', { name: 'Show more' }))
  expect((await dialog.findByRole('checkbox', { name: 'Gamma' })).getAttribute('aria-checked')).toBe('true')
  fireEvent.change(search, { target: { value: 'Beta' } })
  await waitFor(() => expect(backup.listSessions).toHaveBeenLastCalledWith(null, 'Beta'))
  expect((await dialog.findByRole('checkbox', { name: 'Beta' })).getAttribute('aria-checked')).toBe('false')
  expect(dialog.getByText('2 / 3 conversations selected')).toBeTruthy()
  fireEvent.click(dialog.getByRole('button', { name: 'Export Data' }))
  await waitFor(() =>
    expect(backup.export).toHaveBeenCalledWith(expect.objectContaining({ excludedSessionIds: ['b'] }), 'v3')
  )
  expect(backup.getGeneratingSessionIds).toHaveBeenCalledWith(expect.objectContaining({ excludedSessionIds: ['b'] }))
})

it('disables conversation-only export when every conversation is unchecked and supports restoring all selection', async () => {
  await show()
  fireEvent.click(screen.getByRole('button', { name: 'Export Data' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Export Data' }))
  fireEvent.click(dialog.getByRole('checkbox', { name: 'Settings' }))
  fireEvent.click(dialog.getByRole('checkbox', { name: 'Copilots' }))
  fireEvent.click(await dialog.findByRole('checkbox', { name: 'Alpha' }))
  fireEvent.click(dialog.getByRole('checkbox', { name: 'Beta' }))
  expect((dialog.getByRole('button', { name: 'Export Data' }) as HTMLButtonElement).disabled).toBe(true)
  expect(dialog.getByText('0 / 2 conversations selected')).toBeTruthy()
  fireEvent.click(dialog.getByRole('button', { name: 'Select all conversations' }))
  expect(dialog.getByRole('textbox', { name: 'Search conversations' })).toBeTruthy()
  expect(dialog.getByRole('checkbox', { name: 'Alpha' }).getAttribute('aria-checked')).toBe('true')
  expect(dialog.getByRole('checkbox', { name: 'Beta' }).getAttribute('aria-checked')).toBe('true')
  fireEvent.click(dialog.getByRole('button', { name: 'Export Data' }))
  await waitFor(() => expect(backup.export).toHaveBeenCalled())
  expect(backup.export.mock.calls[0][0].excludedSessionIds).toBeUndefined()
  expect(backup.export.mock.calls[0][0].sessionIds).toBeUndefined()
})

it.each(['v3', 'v2'] as const)('passes the selected conversations and categories to %s export', async (format) => {
  await show()
  fireEvent.click(screen.getByRole('button', { name: 'Export Data' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Export Data' }))
  expect(dialog.queryByRole('radio', { name: 'Current format (V3)' })).toBeNull()
  if (format === 'v2') {
    fireEvent.click(dialog.getByRole('button', { name: 'Export for older versions' }))
    expect((dialog.getByRole('radio', { name: 'Current format (V3)' }) as HTMLInputElement).checked).toBe(true)
    fireEvent.click(dialog.getByRole('radio', { name: 'Older versions (V2)' }))
    expect(dialog.getByText(/Use V2 to import this backup into an older Chatbox version/)).toBeTruthy()
  }
  fireEvent.click(dialog.getByRole('checkbox', { name: 'Settings' }))
  fireEvent.click(dialog.getByRole('checkbox', { name: 'Copilots' }))
  await dialog.findByRole('checkbox', { name: 'Beta' })
  fireEvent.click(dialog.getByRole('button', { name: 'Deselect all conversations' }))
  const choice = await dialog.findByRole('checkbox', { name: 'Beta' })
  fireEvent.click(choice)
  fireEvent.click(dialog.getByRole('button', { name: 'Export Data' }))
  await waitFor(() =>
    expect(backup.export).toHaveBeenCalledWith(
      {
        sessions: true,
        sessionIds: ['b'],
        settings: false,
        copilots: false,
        credentials: false,
      },
      format
    )
  )
})

it('exports only selected conversations in V1 and preserves other format choices', async () => {
  await show()
  fireEvent.click(screen.getByRole('button', { name: 'Export Data' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Export Data' }))
  fireEvent.click(dialog.getByRole('checkbox', { name: 'Conversations' }))
  fireEvent.click(dialog.getByRole('checkbox', { name: 'Include credentials' }))
  fireEvent.click(dialog.getByRole('button', { name: 'Export for older versions' }))
  fireEvent.click(dialog.getByRole('radio', { name: 'Conversations only (V1 JSON)' }))
  const conversations = dialog.getByRole('checkbox', { name: 'Conversations' }) as HTMLInputElement
  expect(conversations.checked).toBe(true)
  expect(conversations.disabled).toBe(true)
  expect(dialog.queryByRole('checkbox', { name: 'Settings' })).toBeNull()
  expect(dialog.queryByRole('checkbox', { name: 'Copilots' })).toBeNull()
  expect(dialog.queryByRole('checkbox', { name: 'Include credentials' })).toBeNull()
  expect(dialog.getByText(/V1 includes conversation text/)).toBeTruthy()
  fireEvent.click(dialog.getByRole('radio', { name: 'Current format (V3)' }))
  expect((dialog.getByRole('checkbox', { name: 'Conversations' }) as HTMLInputElement).checked).toBe(false)
  expect((dialog.getByRole('checkbox', { name: 'Include credentials' }) as HTMLInputElement).checked).toBe(true)
  fireEvent.click(dialog.getByRole('radio', { name: 'Conversations only (V1 JSON)' }))
  await dialog.findByRole('checkbox', { name: 'Beta' })
  fireEvent.click(dialog.getByRole('button', { name: 'Deselect all conversations' }))
  expect((dialog.getByRole('button', { name: 'Export Data' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(await dialog.findByRole('checkbox', { name: 'Beta' }))
  const legacyOptions = dialog.getByRole('button', { name: 'Export for older versions' })
  fireEvent.click(legacyOptions)
  expect(legacyOptions.getAttribute('aria-expanded')).toBe('false')
  expect(legacyOptions.textContent).toContain('V1')
  expect(dialog.queryByRole('radio', { name: 'Current format (V3)' })).toBeNull()
  fireEvent.click(dialog.getByRole('button', { name: 'Export Data' }))
  const chosen = { sessions: true, sessionIds: ['b'], settings: false, copilots: false, credentials: false }
  expect(backup.getGeneratingSessionIds).toHaveBeenCalledWith(chosen)
  await waitFor(() => expect(backup.export).toHaveBeenCalledWith(chosen, 'v1'))
})

it.each(['v3', 'v2'] as const)('keeps credentials explicit and coupled to Settings for %s', async (format) => {
  await show()
  fireEvent.click(screen.getByRole('button', { name: 'Export Data' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Export Data' }))
  if (format === 'v2') {
    fireEvent.click(dialog.getByRole('button', { name: 'Export for older versions' }))
    fireEvent.click(dialog.getByRole('radio', { name: 'Older versions (V2)' }))
  }
  const settings = dialog.getByRole('checkbox', { name: 'Settings' }) as HTMLInputElement
  const credentials = dialog.getByRole('checkbox', { name: 'Include credentials' }) as HTMLInputElement
  expect(credentials.checked).toBe(false)
  fireEvent.click(settings)
  fireEvent.click(credentials)
  expect(settings.checked).toBe(true)
  expect(credentials.checked).toBe(true)
  fireEvent.click(settings)
  expect(credentials.checked).toBe(false)
})

it.each([
  ['backup.json', 'application/json', 1],
  ['backup.zip', 'application/zip', 2],
  ['backup.zip', 'application/zip', 3],
])('previews %s (%s, V%s) and requires overwrite confirmation', async (filename, mime, formatVersion) => {
  backup.preview.mockResolvedValue({
    formatVersion,
    selection: { sessions: true, settings: true, copilots: false, credentials: formatVersion !== 3 },
  })
  await show()
  const file = new File(['backup'], filename, { type: mime })
  const input = document.querySelector('input[type="file"]')
  if (!input) throw new Error('Missing backup picker')
  expect(input.getAttribute('accept')).toContain('.json')
  expect(input.getAttribute('accept')).toContain('.zip')
  fireEvent.change(input, { target: { files: [file] } })
  const dialog = within(await screen.findByRole('dialog', { name: 'Import Backup' }))
  expect(backup.preview).toHaveBeenCalledWith(file)
  expect(backup.import).not.toHaveBeenCalled()
  expect(
    dialog.getByText(
      'Credentials in the backup take precedence. Credentials missing from the backup are kept on this device. Model provider and MCP server credentials are kept only if the address is unchanged.'
    )
  ).toBeTruthy()
  fireEvent.click(dialog.getByRole('button', { name: 'Import Backup' }))
  await waitFor(() => expect(backup.import).toHaveBeenCalledWith(file))
})

it.each([1, 2])('omits the credential notice for a V%s memory-only backup', async (formatVersion) => {
  backup.preview.mockResolvedValue({
    formatVersion,
    selection: { sessions: false, settings: true, copilots: false, credentials: false },
  })
  await show()
  const input = document.querySelector('input[type="file"]')
  if (!input) throw new Error('Missing backup picker')
  fireEvent.change(input, { target: { files: [new File(['backup'], 'backup.json')] } })
  const dialog = within(await screen.findByRole('dialog', { name: 'Import Backup' }))
  expect(dialog.queryByText(/Credentials in the backup take precedence/)).toBeNull()
})

it.each([1, 2])('reports %i skipped attachments that are missing locally after export', async (count) => {
  backup.export.mockResolvedValue({
    cleanupPending: false,
    missingResources: count,
    complete: { counts: { warning: 0 } },
  })
  await show()
  fireEvent.click(screen.getByRole('button', { name: 'Export Data' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Export Data' }))
  await dialog.findByRole('checkbox', { name: 'Beta' })
  fireEvent.click(dialog.getByRole('button', { name: 'Export Data' }))
  await screen.findByText('Backup archive created')
  screen.getByText(`Attachments not found on this device were skipped: ${count}. The rest of the backup is complete.`)
})

it('shows portability warnings after a successful import', async () => {
  backup.import.mockResolvedValue({ cleanupPending: false, complete: { counts: { warning: 2 } } })
  await show()
  const file = new File(['zip'], 'backup.zip', { type: 'application/zip' })
  const input = document.querySelector('input[type="file"]')
  if (!input) throw new Error('Missing backup picker')
  fireEvent.change(input, { target: { files: [file] } })
  const dialog = within(await screen.findByRole('dialog', { name: 'Import Backup' }))
  fireEvent.click(dialog.getByRole('button', { name: 'Import Backup' }))
  await screen.findByText('2 portability warnings. Local file links and retrieval indexes are not included.')
})

it('reports actual imports separately from skipped records and bounds expandable issue details', async () => {
  backup.import.mockResolvedValue({
    cleanupPending: true,
    complete: { counts: { warning: 3, session: 999, message: 999 } },
    importReport: {
      importedSessions: 2,
      importedResources: 1,
      importedGlobals: 3,
      importedMessages: 7,
      skippedRecords: 4,
      issueCount: 102,
      issues: Array.from({ length: 100 }, (_, index) => ({
        code: 'missing-thread',
        sessionId: 'session-a',
        objectId: `message-${index}`,
        message: 'Missing thread',
      })),
    },
  })
  await show()
  const input = document.querySelector('input[type="file"]')
  if (!input) throw new Error('Missing backup picker')
  fireEvent.change(input, { target: { files: [new File(['zip'], 'edited.zip')] } })
  fireEvent.click(
    within(await screen.findByRole('dialog', { name: 'Import Backup' })).getByRole('button', { name: 'Import Backup' })
  )
  await screen.findByText('Imported 2 conversations and 7 messages.')
  expect(screen.getByText('Skipped 4 records.')).toBeTruthy()
  expect(screen.getByText('102 import issues found.')).toBeTruthy()
  expect(screen.getByText(/Some temporary files could not be removed/)).toBeTruthy()
  expect(
    screen.getByText('3 portability warnings. Local file links and retrieval indexes are not included.')
  ).toBeTruthy()
  expect(screen.queryByText('Object: message-0')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Show import details' }))
  expect(screen.getByText('2 additional issues are not shown.')).toBeTruthy()
  expect(screen.getAllByText('A message whose thread is missing was skipped.')).toHaveLength(100)
  expect(screen.getByText('Object: message-99')).toBeTruthy()
  expect(screen.queryByText('Object: message-100')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Hide import details' }))
  expect(screen.queryByText('Object: message-0')).toBeNull()
})

it('tells the user when invalid backup settings were skipped', async () => {
  backup.import.mockResolvedValue({
    cleanupPending: false,
    complete: { counts: { warning: 0 } },
    importReport: {
      importedSessions: 1,
      importedMessages: 2,
      importedResources: 0,
      importedGlobals: 0,
      skippedRecords: 1,
      settingsSkipped: true,
      issueCount: 1,
      issues: [{ code: 'invalid-settings', objectId: 'settings', message: 'Invalid settings' }],
    },
  })
  await show()
  const input = document.querySelector('input[type="file"]')
  if (!input) throw new Error('Missing backup picker')
  fireEvent.change(input, { target: { files: [new File(['zip'], 'backup.zip')] } })
  fireEvent.click(
    within(await screen.findByRole('dialog', { name: 'Import Backup' })).getByRole('button', { name: 'Import Backup' })
  )
  await screen.findByText('Imported 1 conversations and 2 messages.')
  expect(
    screen.getByText('Settings in the backup are invalid and were skipped. Current settings were kept.')
  ).toBeTruthy()
})

it('checks all generation before opening the import picker and lists names', async () => {
  backup.getGeneratingSessionIds.mockReturnValue(['b'])
  await show()
  fireEvent.click(screen.getByRole('button', { name: 'Import Backup' }))
  const dialog = within(await screen.findByRole('dialog', { name: 'Conversations are still generating.' }))
  await dialog.findByText('Finish or stop generation in these conversations before importing: Beta')
  expect(backup.getGeneratingSessionIds).toHaveBeenCalledWith()
  expect(backup.preview).not.toHaveBeenCalled()
  expect(backup.import).not.toHaveBeenCalled()
})

it('blocks only selected generating conversations when export is confirmed', async () => {
  backup.getGeneratingSessionIds.mockImplementation((selection: { sessionIds?: string[] }) =>
    selection.sessionIds?.includes('b') ? ['b'] : []
  )
  await show()
  fireEvent.click(screen.getByRole('button', { name: 'Export Data' }))
  expect(backup.getGeneratingSessionIds).not.toHaveBeenCalled()
  const dialog = within(screen.getByRole('dialog', { name: 'Export Data' }))
  await dialog.findByRole('checkbox', { name: 'Beta' })
  fireEvent.click(dialog.getByRole('button', { name: 'Deselect all conversations' }))
  fireEvent.click(await dialog.findByRole('checkbox', { name: 'Beta' }))
  fireEvent.click(dialog.getByRole('button', { name: 'Export Data' }))
  await screen.findByText('Finish or stop generation in these conversations before exporting: Beta')
  expect(backup.export).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog', { name: 'Export Data' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'OK' }))
  const resumed = within(screen.getByRole('dialog', { name: 'Export Data' }))
  fireEvent.click(await resumed.findByRole('checkbox', { name: 'Beta' }))
  fireEvent.click(resumed.getByRole('checkbox', { name: 'Alpha' }))
  fireEvent.click(resumed.getByRole('button', { name: 'Export Data' }))
  await waitFor(() => expect(backup.export).toHaveBeenCalledWith(expect.objectContaining({ sessionIds: ['a'] }), 'v3'))
})

it('reports completed changes after a cancelled partial import', async () => {
  const { BackupImportError } = await import('@chatbox/core/backup-v3')
  const partial: import('@chatbox/core/backup-v3').BackupResult = {
    cleanupPending: false,
    manifest: {
      format: 'chatbox-backup',
      formatVersion: 3,
      layout: 'rows',
      archiveId: 'archive',
      createdAt: '',
      producer: 'test',
      selection: { sessions: true, settings: true, copilots: false, credentials: false },
    },
    complete: {
      archiveId: 'archive',
      counts: { resource: 1, global: 2, session: 1, thread: 1, message: 2, warning: 0 },
      resourceBytes: 0,
      dataBytes: 0,
      entryCount: 4,
      uncompressedBytes: 0,
    },
    importReport: {
      importedSessions: 1,
      importedMessages: 2,
      importedResources: 1,
      importedGlobals: 2,
      skippedRecords: 0,
      issueCount: 0,
      issues: [],
    },
  }
  const cancellation = new BackupImportError(new DOMException('Cancelled', 'AbortError'), partial)
  backup.import.mockRejectedValue(cancellation)
  await show()
  const input = document.querySelector('input[type="file"]')
  if (!input) throw new Error('Missing backup picker')
  fireEvent.change(input, { target: { files: [new File(['zip'], 'backup.zip')] } })
  fireEvent.click(
    within(await screen.findByRole('dialog', { name: 'Import Backup' })).getByRole('button', { name: 'Import Backup' })
  )
  await screen.findByText('Import incomplete. Completed changes have been kept.')
  expect(screen.getByText('Imported 1 conversations and 2 messages.')).toBeTruthy()
  expect(screen.getByText('Imported 1 resources and 2 settings records.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Done' }))
  expect(screen.queryByRole('dialog', { name: 'Import Backup' })).toBeNull()
})

it('shows cancellation feedback when import stops before its manifest is read', async () => {
  backup.import.mockRejectedValue(new DOMException('Cancelled', 'AbortError'))
  await show()
  const input = document.querySelector('input[type="file"]')
  if (!input) throw new Error('Missing backup picker')
  fireEvent.change(input, { target: { files: [new File(['zip'], 'backup.zip')] } })
  fireEvent.click(
    within(await screen.findByRole('dialog', { name: 'Import Backup' })).getByRole('button', { name: 'Import Backup' })
  )
  await screen.findByText('Import incomplete. Completed changes have been kept.')
  expect(screen.getByText('Import cancelled.')).toBeTruthy()
})

it('defaults export error handling to stop immediately and lets the user opt into skipping failed conversations', async () => {
  backup.export.mockResolvedValueOnce({
    cleanupPending: false,
    complete: { counts: { warning: 0 } },
    skippedSessions: [{ id: 'b', name: 'Beta', message: 'database disk image is malformed' }],
  })
  await show()
  fireEvent.click(screen.getByRole('button', { name: 'Export Data' }))
  const dialog = within(screen.getByRole('dialog', { name: 'Export Data' }))
  const abortRadio = dialog.getByRole('radio', { name: 'Stop export immediately' }) as HTMLInputElement
  const skipRadio = dialog.getByRole('radio', { name: 'Skip failed conversations and continue' }) as HTMLInputElement
  expect(abortRadio.checked).toBe(true)
  expect(skipRadio.checked).toBe(false)

  fireEvent.click(dialog.getByRole('checkbox', { name: 'Conversations' }))
  expect(dialog.queryByRole('radio', { name: 'Stop export immediately' })).toBeNull()
  fireEvent.click(dialog.getByRole('checkbox', { name: 'Conversations' }))

  fireEvent.click(dialog.getByRole('radio', { name: 'Skip failed conversations and continue' }))
  await dialog.findByRole('checkbox', { name: 'Alpha' })
  fireEvent.click(dialog.getByRole('button', { name: 'Export Data' }))

  await waitFor(() =>
    expect(backup.export).toHaveBeenCalledWith(expect.objectContaining({ onConversationError: 'skip' }), 'v3')
  )
  await screen.findByText('Skipped 1 conversations that failed to export. The rest of the backup is complete.')
  expect(screen.getByText('Skipped conversations: Beta')).toBeTruthy()
})
