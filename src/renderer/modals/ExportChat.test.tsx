// @vitest-environment jsdom

import NiceModal from '@ebay/nice-modal-react'
import { MantineProvider } from '@mantine/core'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import { beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('@/navigation', () => ({ useRouteSessionId: () => 'session-1' }))

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn(
    (query: string): MediaQueryList => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    })
  ),
})

Object.defineProperty(globalThis, 'ResizeObserver', {
  writable: true,
  value: class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
})

const { mockExportSessionChat } = vi.hoisted(() => ({
  mockExportSessionChat: vi.fn(),
}))

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: vi.fn() },
  useTranslation: () => ({
    t: (key: string, args?: { messages: number }) => key.replace('{{messages}}', String(args?.messages)),
  }),
}))

vi.mock('@/hooks/useScreenChange', () => ({
  useIsSmallScreen: () => false,
}))

vi.mock('@/stores/session/export', () => ({
  exportSessionChat: mockExportSessionChat,
}))

import ExportChat from './ExportChat'

const modalId = 'export-chat-test'
NiceModal.register(modalId, ExportChat)

function showExportModal(thread?: { sessionId: string; threadId: string }) {
  const store = createStore()
  render(
    <MantineProvider>
      <Provider store={store}>
        <NiceModal.Provider />
      </Provider>
    </MantineProvider>
  )
  act(() => {
    void NiceModal.show(modalId, { thread })
  })
}

describe('ExportChat', () => {
  beforeEach(() => {
    mockExportSessionChat.mockReset()
    mockExportSessionChat.mockResolvedValue(undefined)
  })

  test('exports only the current branch by default', async () => {
    showExportModal()

    const checkbox = await screen.findByRole('checkbox', { name: 'Export all branches' })
    expect((checkbox as HTMLInputElement).checked).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))

    expect(mockExportSessionChat).toHaveBeenCalledWith('session-1', 'all_threads', 'HTML', false, expect.any(Object))
  })

  test('allows exporting final answers independently of the branch selection', async () => {
    showExportModal()
    const answers = await screen.findByRole('checkbox', { name: 'Only include final answers in assistant replies' })
    expect((answers as HTMLInputElement).checked).toBe(false)
    fireEvent.click(answers)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Export all branches' }))
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))
    expect(mockExportSessionChat).toHaveBeenCalledWith(
      'session-1',
      'all_threads',
      'HTML',
      true,
      expect.objectContaining({ finalAnswersOnly: true })
    )
  })

  test('allows exporting all branches explicitly', async () => {
    showExportModal()

    const checkbox = await screen.findByRole('checkbox', { name: 'Export all branches' })
    fireEvent.click(checkbox)
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))

    expect(mockExportSessionChat).toHaveBeenCalledWith('session-1', 'all_threads', 'HTML', true, expect.any(Object))
  })

  test('exports the selected historical thread with its own session identity', async () => {
    showExportModal({ sessionId: 'archived-session', threadId: 'archived-thread' })

    const checkbox = await screen.findByRole('checkbox', { name: 'Export all branches' })
    expect(screen.queryByText('Scope')).toBeNull()
    fireEvent.click(checkbox)
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))

    expect(mockExportSessionChat).toHaveBeenCalledWith(
      'archived-session',
      { threadId: 'archived-thread' },
      'HTML',
      true,
      expect.any(Object)
    )
  })
  test('keeps the dialog open and prevents duplicate exports while the operation is pending', async () => {
    let finish: (() => void) | undefined
    mockExportSessionChat.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve
      })
    )
    showExportModal()
    const button = await screen.findByRole('button', { name: 'Export' })
    fireEvent.click(button)
    expect((button as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.click(button)
    expect(mockExportSessionChat).toHaveBeenCalledTimes(1)
    await act(async () => finish?.())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  test('shows a readable export error and allows retrying with the same options', async () => {
    mockExportSessionChat.mockRejectedValueOnce(new Error('Session read failed'))
    showExportModal()
    fireEvent.click(await screen.findByRole('button', { name: 'Export' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Session read failed')
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Export' }) as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Export' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(mockExportSessionChat).toHaveBeenCalledTimes(2)
  })

  test('keeps a canceled export available without displaying an error', async () => {
    mockExportSessionChat.mockRejectedValueOnce(new DOMException('Save canceled', 'AbortError'))
    showExportModal()
    fireEvent.click(await screen.findByRole('button', { name: 'Export' }))
    await waitFor(() => expect(mockExportSessionChat).toHaveBeenCalledOnce())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('dialog')).toBeTruthy()
  })
  test('clears a previous export error when the dialog is reopened', async () => {
    mockExportSessionChat.mockRejectedValueOnce(new Error('Session read failed'))
    showExportModal()
    fireEvent.click(await screen.findByRole('button', { name: 'Export' }))
    await screen.findByRole('alert')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    act(() => {
      void NiceModal.show(modalId)
    })
    await screen.findByRole('dialog')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('can cancel while formatting and disables cancellation once saving starts', async () => {
    let finish: (() => void) | undefined
    mockExportSessionChat.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        })
    )
    showExportModal()
    fireEvent.click(await screen.findByRole('button', { name: 'Export' }))
    const options = mockExportSessionChat.mock.calls[0][4]
    act(() => options.onProgress(100))
    expect(screen.getByRole('status').textContent).toContain('100')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(options.signal.aborted).toBe(true)
    await act(async () => finish?.())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    act(() => {
      void NiceModal.show(modalId)
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Export' }))
    act(() => mockExportSessionChat.mock.calls[1][4].onSaving())
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true)
    await act(async () => finish?.())
  })
})
