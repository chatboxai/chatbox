// @vitest-environment jsdom

import { Dialog } from '@mui/material'
import { act, render, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import useShortcut from './useShortcut'

const mocks = vi.hoisted(() => ({
  startNewThread: vi.fn(() => Promise.resolve()),
  focusMessageInput: vi.fn(),
  windowFocusedHandler: undefined as (() => void) | undefined,
  windowShowHandler: undefined as (() => void) | undefined,
  pathname: '/session/session-1',
  toggleSessionWebBrowsing: vi.fn(),
  setOpenSearchDialog: vi.fn(),
}))

vi.mock('@/modals/settings-navigation', () => ({
  navigateToSettings: vi.fn(),
}))

vi.mock('@/navigation', () => ({
  getRouter: () => ({
    state: { location: { pathname: mocks.pathname } },
    navigate: vi.fn(),
  }),
  getRouteSessionId: () => mocks.pathname.match(/^\/session\/([^/]+)/)?.[1] ?? null,
}))

vi.mock('@/stores/uiStore', () => ({
  uiStore: {
    getState: () => ({
      openSearchDialog: false,
      toggleSessionWebBrowsing: mocks.toggleSessionWebBrowsing,
      setOpenSearchDialog: mocks.setOpenSearchDialog,
    }),
    setState: vi.fn(),
  },
}))

vi.mock('../packages/navigator', () => ({
  getOS: () => 'Mac',
}))

vi.mock('../platform', () => ({
  default: {
    type: 'desktop',
    onWindowFocused: (handler: () => void) => {
      mocks.windowFocusedHandler = handler
      return vi.fn()
    },
    onWindowShow: (handler: () => void) => {
      mocks.windowShowHandler = handler
      return vi.fn()
    },
  },
}))

vi.mock('../stores/session/crud', () => ({
  switchToIndex: vi.fn(),
  switchToNext: vi.fn(),
}))

vi.mock('../stores/session/threads', () => ({
  startNewThread: mocks.startNewThread,
}))

vi.mock('../stores/settingsStore', () => ({
  settingsStore: {
    getState: () => ({
      shortcuts: {
        messageListRefreshContext: 'mod+shift+n',
        newPictureChat: '',
      },
    }),
  },
}))

vi.mock('./dom', () => ({
  messageInputID: 'message-input',
  focusMessageInput: mocks.focusMessageInput,
}))

vi.mock('./useScreenChange', () => ({
  useIsSmallScreen: () => false,
}))

describe('useShortcut', () => {
  afterEach(() => {
    vi.clearAllMocks()
    document.body.innerHTML = ''
    mocks.windowFocusedHandler = undefined
    mocks.windowShowHandler = undefined
    mocks.pathname = '/session/session-1'
  })

  test.each([
    ['/session/session-1', false],
    ['/', true],
  ])('opens search from %s limited to global results: %s', (pathname, globalOnly) => {
    mocks.pathname = pathname
    const { unmount } = renderHook(() => useShortcut())

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true }))
    })

    expect(mocks.setOpenSearchDialog).toHaveBeenCalledWith(true, globalOnly)
    unmount()
  })

  test.each([
    ['/session/session-1', 'session-1'],
    ['/', 'new'],
  ])('toggles web browsing for the session shown at %s', (pathname, sessionId) => {
    mocks.pathname = pathname
    const { unmount } = renderHook(() => useShortcut())

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', metaKey: true }))
    })

    expect(mocks.toggleSessionWebBrowsing).toHaveBeenCalledWith(sessionId)
    unmount()
  })

  test('handles keyboard shortcuts through the settings projection', () => {
    const { unmount } = renderHook(() => useShortcut())

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', metaKey: true, shiftKey: true }))
    })

    expect(mocks.startNewThread).toHaveBeenCalledWith('session-1')
    unmount()
  })

  describe('auto-focus on window activation', () => {
    test('focuses the composer when nothing else owns focus', () => {
      const { unmount } = renderHook(() => useShortcut())

      act(() => mocks.windowFocusedHandler?.())

      expect(mocks.focusMessageInput).toHaveBeenCalledTimes(1)
      unmount()
    })

    test('keeps focus away from the composer while a dialog is visible', () => {
      document.body.innerHTML = '<div role="dialog"><textarea id="edit-message"></textarea></div>'
      const { unmount } = renderHook(() => useShortcut())

      act(() => mocks.windowFocusedHandler?.())

      expect(mocks.focusMessageInput).not.toHaveBeenCalled()
      unmount()
    })

    test('ignores a closed keep-mounted dialog', () => {
      const dialog = render(
        <Dialog open={false} keepMounted>
          <div>Closed search dialog</div>
        </Dialog>
      )
      expect(document.querySelector('[role="dialog"]')).not.toBeNull()
      const { unmount } = renderHook(() => useShortcut())

      act(() => mocks.windowFocusedHandler?.())

      expect(mocks.focusMessageInput).toHaveBeenCalledTimes(1)
      unmount()
      dialog.unmount()
    })

    test('preserves focus in another editable control', () => {
      document.body.innerHTML = '<input id="thread-name" />'
      document.getElementById('thread-name')?.focus()
      const { unmount } = renderHook(() => useShortcut())

      act(() => mocks.windowFocusedHandler?.())

      expect(document.activeElement?.id).toBe('thread-name')
      expect(mocks.focusMessageInput).not.toHaveBeenCalled()
      unmount()
    })

    test('allows the composer to regain focus when it was already active', () => {
      document.body.innerHTML = '<textarea id="message-input"></textarea>'
      document.getElementById('message-input')?.focus()
      const { unmount } = renderHook(() => useShortcut())

      act(() => mocks.windowShowHandler?.())

      expect(mocks.focusMessageInput).toHaveBeenCalledTimes(1)
      unmount()
    })
  })
})
