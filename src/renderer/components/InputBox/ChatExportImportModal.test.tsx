// @vitest-environment jsdom
import { MantineProvider } from '@mantine/core'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { consumePendingBackupImport, setPendingBackupImport } from '@/app/pending-backup-import'
import { ChatExportImportModal } from './ChatExportImportModal'
import type { ChatExportPromptBatch } from './chatExportAttachment'

const mocks = vi.hoisted(() => ({
  navigateToSettings: vi.fn(),
  importSessionFile: vi.fn(),
  importHtmlFile: vi.fn(),
  switchCurrentSession: vi.fn(),
  toastAdd: vi.fn(),
}))

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? key.replace(/\{\{(\w+)\}\}/g, (_, token: string) => String(params[token] ?? '')) : key,
  }),
}))

vi.mock('@/components/common/AdaptiveModal', () => {
  const AdaptiveModal = ({ opened, title, children }: { opened: boolean; title?: ReactNode; children?: ReactNode }) =>
    opened ? (
      <div role="dialog">
        <div>{title}</div>
        {children}
      </div>
    ) : null
  AdaptiveModal.Actions = ({ children }: { children?: ReactNode }) => <div>{children}</div>
  AdaptiveModal.CloseButton = ({ onClick, disabled }: { onClick?: () => void; disabled?: boolean }) => (
    <button type="button" onClick={onClick} disabled={disabled}>
      Cancel
    </button>
  )
  return { AdaptiveModal }
})

vi.mock('@/modals/settings-navigation', () => ({
  navigateToSettings: mocks.navigateToSettings,
}))

vi.mock('@/app/renderer-backup', () => ({
  rendererBackupService: {
    importSessionFile: mocks.importSessionFile,
    importHtmlFile: mocks.importHtmlFile,
  },
}))

vi.mock('@/stores/session/crud', () => ({
  switchCurrentSession: mocks.switchCurrentSession,
}))

vi.mock('@/stores/toastActions', () => ({
  add: mocks.toastAdd,
}))

beforeEach(() => {
  vi.clearAllMocks()
  setPendingBackupImport(null)
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: () => ({
      matches: false,
      media: '',
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  })
})

function renderModal(
  batch: ChatExportPromptBatch,
  onClose = vi.fn(),
  onAttachNormally = vi.fn(),
  onClearQueue?: () => void,
  onImportComplete?: (sessionId: string) => void
) {
  return render(
    <MantineProvider>
      <ChatExportImportModal
        batch={batch}
        onClose={onClose}
        onClearQueue={onClearQueue}
        onImportComplete={onImportComplete}
        onAttachNormally={onAttachNormally}
      />
    </MantineProvider>
  )
}

afterEach(() => {
  cleanup()
})

describe('ChatExportImportModal', () => {
  it('hands off Chatbox backup ZIP to Settings and clears remaining prompt queue', () => {
    const file = new File(['zip'], 'chatbox-backup.zip', { type: 'application/zip' })
    const onClose = vi.fn()
    const onClearQueue = vi.fn()
    renderModal(
      {
        kind: 'chatbox-backup',
        item: {
          file,
          canAttachNormally: false,
          detected: {
            kind: 'chatbox-backup',
            formatVersion: 3,
            selection: { sessions: true, settings: true, copilots: false, credentials: false },
          },
        },
      },
      onClose,
      vi.fn(),
      onClearQueue
    )

    expect(screen.getByText('Chatbox backup detected')).toBeTruthy()
    expect(screen.queryByText('Attach as file')).toBeNull()

    fireEvent.click(screen.getByText('Go to Settings to import'))
    expect(consumePendingBackupImport('chatbox-backup')).toBe(file)
    expect(mocks.navigateToSettings).toHaveBeenCalledWith('/data')
    expect(onClearQueue).toHaveBeenCalledTimes(1)
  })

  it('hands off DeepSeek archive to Settings', () => {
    const file = new File(['zip'], 'deepseek.zip', { type: 'application/zip' })
    const onClose = vi.fn()
    renderModal(
      {
        kind: 'deepseek-archive',
        item: {
          file,
          canAttachNormally: false,
          detected: { kind: 'deepseek-archive', conversationCount: 5 },
        },
      },
      onClose
    )

    expect(screen.getByText('DeepSeek export detected')).toBeTruthy()
    fireEvent.click(screen.getByText('Go to Settings to import'))
    expect(consumePendingBackupImport('deepseek-archive')).toBe(file)
    expect(mocks.navigateToSettings).toHaveBeenCalledWith('/data')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('imports single session JSONL directly as a new conversation and switches to it', async () => {
    const file = new File(['{}'], 'rp.jsonl')
    const onClose = vi.fn()
    mocks.importSessionFile.mockResolvedValue({
      sessionId: 'imported-1',
      sessionName: 'RP Story',
      importedMessages: 10,
      importedImages: 0,
      missingResources: 1,
      lossy: false,
      idRemapped: true,
    })

    renderModal(
      {
        kind: 'chatbox-session',
        items: [
          {
            file,
            canAttachNormally: false,
            detected: { kind: 'chatbox-session-jsonl', sessionId: 'orig-1', sessionName: 'RP Story' },
          },
        ],
      },
      onClose
    )

    expect(screen.getByText('Chatbox conversation file detected')).toBeTruthy()
    fireEvent.click(screen.getByText('Import as new conversation'))

    await waitFor(() => {
      expect(mocks.importSessionFile).toHaveBeenCalledWith(file, 'chatbox-session-jsonl')
      expect(mocks.switchCurrentSession).toHaveBeenCalledWith('imported-1')
      expect(onClose).toHaveBeenCalledTimes(1)
    })
    expect(mocks.toastAdd).toHaveBeenCalledWith(
      'Imported "RP Story" as a new conversation. Some images or attachments were not included in this file.'
    )
  })

  it('shows lossy warning for exported HTML and supports Attach as file fallback', async () => {
    const file = new File(['<html></html>'], 'story.html', { type: 'text/html' })
    const onClose = vi.fn()
    const onAttachNormally = vi.fn()
    renderModal(
      {
        kind: 'chatbox-html',
        items: [
          {
            file,
            canAttachNormally: true,
            detected: { kind: 'chatbox-html', variant: 'static', sessionName: 'Story' },
          },
        ],
      },
      onClose,
      onAttachNormally
    )

    expect(screen.getByText('Exported HTML conversation detected')).toBeTruthy()
    expect(screen.getByText(/lossy recovery/i)).toBeTruthy()

    fireEvent.click(screen.getByText('Attach as file'))
    expect(onAttachNormally).toHaveBeenCalledWith([file])
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('does not re-import already succeeded files when retrying a multi-file batch after partial failure', async () => {
    const firstFile = new File(['{}'], 'first.jsonl')
    const secondFile = new File(['{}'], 'second.jsonl')
    const onClose = vi.fn()
    mocks.importSessionFile
      .mockResolvedValueOnce({
        sessionId: 's-1',
        sessionName: 'First',
        importedMessages: 2,
        importedImages: 0,
        missingResources: 0,
        lossy: false,
        idRemapped: false,
      })
      .mockRejectedValueOnce(new Error('Temporary error'))
      .mockResolvedValueOnce({
        sessionId: 's-2',
        sessionName: 'Second',
        importedMessages: 3,
        importedImages: 0,
        missingResources: 0,
        lossy: false,
        idRemapped: false,
      })

    renderModal(
      {
        kind: 'chatbox-session',
        items: [
          {
            file: firstFile,
            canAttachNormally: false,
            detected: { kind: 'chatbox-session-jsonl', sessionId: 'orig-1', sessionName: 'First' },
          },
          {
            file: secondFile,
            canAttachNormally: false,
            detected: { kind: 'chatbox-session-jsonl', sessionId: 'orig-2', sessionName: 'Second' },
          },
        ],
      },
      onClose
    )

    fireEvent.click(screen.getByText('Import 2 conversations'))
    await waitFor(() => {
      expect(screen.getByText('Temporary error')).toBeTruthy()
    })
    expect(mocks.importSessionFile).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByText('Import as new conversation'))
    await waitFor(() => {
      expect(mocks.importSessionFile).toHaveBeenCalledTimes(3)
      expect(mocks.importSessionFile).toHaveBeenLastCalledWith(secondFile, 'chatbox-session-jsonl')
      expect(mocks.switchCurrentSession).toHaveBeenCalledWith('s-1')
      expect(onClose).toHaveBeenCalledTimes(1)
    })
  })

  it('delegates session switching to onImportComplete when provided so queued prompts are preserved', async () => {
    const file = new File(['{}'], 'rp.jsonl')
    const onClose = vi.fn()
    const onImportComplete = vi.fn()
    mocks.importSessionFile.mockResolvedValue({
      sessionId: 'deferred-1',
      sessionName: 'Queued RP',
      importedMessages: 4,
      importedImages: 0,
      missingResources: 0,
      lossy: false,
      idRemapped: false,
    })

    renderModal(
      {
        kind: 'chatbox-session',
        items: [
          {
            file,
            canAttachNormally: false,
            detected: { kind: 'chatbox-session-jsonl', sessionId: 'orig-q', sessionName: 'Queued RP' },
          },
        ],
      },
      onClose,
      vi.fn(),
      undefined,
      onImportComplete
    )

    fireEvent.click(screen.getByText('Import as new conversation'))
    await waitFor(() => {
      expect(onImportComplete).toHaveBeenCalledWith('deferred-1')
      expect(onClose).toHaveBeenCalledTimes(1)
    })
    expect(mocks.switchCurrentSession).not.toHaveBeenCalled()
  })
})
