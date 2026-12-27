// @vitest-environment jsdom

import { type BuiltInBrowserTabs, EMPTY_BUILT_IN_BROWSER_STATE } from '@shared/built-in-browser'
import type { SessionHeader } from '@shared/types'
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rendererApplication } from '@/app/renderer-application'
import { DEFAULT_SESSION_PANEL, uiStore } from '@/stores/uiStore'
import { useBrowserTabPanelSync, usePersistedSessionEdit } from './SessionSidePanel'

const panel = () => uiStore.getState().sessionPanels.s1 ?? DEFAULT_SESSION_PANEL

function tabs(entries: Array<[string, boolean]>): BuiltInBrowserTabs {
  return {
    sessionId: 's1',
    tabs: entries.map(([id, reading]) => ({
      ...EMPTY_BUILT_IN_BROWSER_STATE,
      id,
      url: `https://${id}.example/`,
      reading,
    })),
  }
}

describe('browser tabs in the conversation panel', () => {
  beforeEach(() => {
    uiStore.setState({ sessionPanels: {} })
  })

  it('opens the panel on a tab that starts reading, and keeps it closed while another tab is still reading', () => {
    const { rerender } = renderHook(({ state }) => useBrowserTabPanelSync('s1', state), {
      initialProps: { state: tabs([['t1', true]]) },
    })
    expect(panel()).toMatchObject({ open: true, tab: 'web', webTab: 't1' })

    rerender({
      state: tabs([
        ['t1', true],
        ['t2', true],
      ]),
    })
    expect(panel()).toMatchObject({ webTab: 't1', unseenWebTabs: ['t2'] })

    uiStore.getState().closeSessionPanel('s1')
    rerender({
      state: tabs([
        ['t1', false],
        ['t2', true],
      ]),
    })
    expect(panel().open).toBe(false)

    rerender({
      state: tabs([
        ['t1', true],
        ['t2', true],
      ]),
    })
    expect(panel()).toMatchObject({ open: true, webTab: 't1' })
  })

  it('moves to the neighbouring tab when the shown tab closes and treats it as seen', () => {
    const { rerender } = renderHook(({ state }) => useBrowserTabPanelSync('s1', state), {
      initialProps: {
        state: tabs([
          ['t1', true],
          ['t2', false],
        ]),
      },
    })
    rerender({
      state: tabs([
        ['t1', false],
        ['t2', true],
      ]),
    })
    expect(panel()).toMatchObject({ webTab: 't1', unseenWebTabs: ['t2'] })

    rerender({ state: tabs([['t2', false]]) })
    expect(panel()).toMatchObject({ tab: 'web', webTab: 't2', unseenWebTabs: [] })

    rerender({ state: tabs([]) })
    expect(panel()).toMatchObject({ tab: 'settings', webTab: undefined })
  })
})

describe('browser fullscreen state in the conversation panel', () => {
  beforeEach(() => {
    uiStore.setState({
      showSidebar: true,
      sidebarBeforeBrowserFullscreen: null,
      sessionPanels: {},
    })
  })

  it('auto-collapses the sidebar on enter and restores it on exit', () => {
    uiStore.getState().openSessionPanel('s1', 'web', 't1')
    uiStore.getState().setBrowserFullscreen('s1', true)

    expect(panel()).toMatchObject({
      open: true,
      tab: 'web',
      webTab: 't1',
      browserFullscreen: true,
      fullscreenChatDock: 'input',
    })
    expect(uiStore.getState().showSidebar).toBe(false)
    expect(uiStore.getState().sidebarBeforeBrowserFullscreen).toEqual({ sessionId: 's1', showSidebar: true })

    uiStore.getState().setBrowserFullscreen('s1', false)
    expect(panel().browserFullscreen).toBe(false)
    expect(panel().fullscreenChatDock).toBe('input')
    expect(uiStore.getState().showSidebar).toBe(true)
    expect(uiStore.getState().sidebarBeforeBrowserFullscreen).toBeNull()
  })

  it('keeps the sidebar collapsed when a previous fullscreen session is deleted', () => {
    const store = uiStore.getState()
    store.openSessionPanel('s1', 'web', 't1')
    store.setBrowserFullscreen('s1', true)
    store.restoreSidebarAfterBrowserFullscreen('s1')
    store.openSessionPanel('s2', 'web', 't2')
    store.setBrowserFullscreen('s2', true)
    store.clearSessionPanel('s1')
    expect(uiStore.getState().showSidebar).toBe(false)
    store.setBrowserFullscreen('s2', false)
    expect(uiStore.getState().showSidebar).toBe(true)
  })

  it('preserves a sidebar that was already collapsed before fullscreen', () => {
    uiStore.setState({ showSidebar: false })
    uiStore.getState().openSessionPanel('s1', 'web', 't1')
    uiStore.getState().toggleBrowserFullscreen('s1')
    expect(uiStore.getState().showSidebar).toBe(false)
    expect(uiStore.getState().sidebarBeforeBrowserFullscreen).toEqual({ sessionId: 's1', showSidebar: false })

    uiStore.getState().toggleBrowserFullscreen('s1')
    expect(uiStore.getState().showSidebar).toBe(false)
    expect(uiStore.getState().sidebarBeforeBrowserFullscreen).toBeNull()
  })

  it('respects manual sidebar toggles made during fullscreen', () => {
    uiStore.getState().openSessionPanel('s1', 'web', 't1')
    uiStore.getState().setBrowserFullscreen('s1', true)
    expect(uiStore.getState().showSidebar).toBe(false)

    uiStore.getState().setShowSidebar(true)
    expect(uiStore.getState().showSidebar).toBe(true)
    expect(uiStore.getState().sidebarBeforeBrowserFullscreen).toBeNull()

    uiStore.getState().setBrowserFullscreen('s1', false)
    expect(uiStore.getState().showSidebar).toBe(true)
  })

  it('refuses fullscreen outside an open web tab and exits when leaving web tabs', () => {
    uiStore.getState().openSessionPanel('s1', 'settings')
    uiStore.getState().setBrowserFullscreen('s1', true)
    expect(panel().browserFullscreen).toBeFalsy()
    expect(uiStore.getState().showSidebar).toBe(true)

    uiStore.getState().openSessionPanel('s1', 'web', 't1')
    uiStore.getState().setBrowserFullscreen('s1', true)
    expect(panel().browserFullscreen).toBe(true)

    uiStore.getState().openSessionPanel('s1', 'web', 't2')
    expect(panel()).toMatchObject({ tab: 'web', webTab: 't2', browserFullscreen: true })

    uiStore.getState().forgetSessionWebTab('s1', 't2', 't1')
    expect(panel()).toMatchObject({ tab: 'web', webTab: 't1', browserFullscreen: true })

    uiStore.getState().forgetSessionWebTab('s1', 't1', undefined)
    expect(panel()).toMatchObject({ tab: 'settings', webTab: undefined, browserFullscreen: false })
    expect(uiStore.getState().showSidebar).toBe(true)
  })

  it('exits fullscreen and restores sidebar on switching to settings, closing, or clearing', () => {
    uiStore.getState().openSessionPanel('s1', 'web', 't1')
    uiStore.getState().setBrowserFullscreen('s1', true)
    uiStore.getState().openSessionPanel('s1', 'settings')
    expect(panel().browserFullscreen).toBe(false)
    expect(uiStore.getState().showSidebar).toBe(true)

    uiStore.getState().openSessionPanel('s1', 'web', 't1')
    uiStore.getState().setBrowserFullscreen('s1', true)
    uiStore.getState().closeSessionPanel('s1')
    expect(panel()).toMatchObject({ open: false, browserFullscreen: false })
    expect(uiStore.getState().showSidebar).toBe(true)

    uiStore.getState().openSessionPanel('s1', 'web', 't1')
    uiStore.getState().setBrowserFullscreen('s1', true)
    uiStore.getState().clearSessionPanel('s1')
    expect(uiStore.getState().sessionPanels.s1).toBeUndefined()
    expect(uiStore.getState().showSidebar).toBe(true)
  })

  it('transitions between input, panel, and expanded floating modes and resets to input on exit', () => {
    uiStore.getState().openSessionPanel('s1', 'web', 't1')
    uiStore.getState().setBrowserFullscreen('s1', true)
    expect(panel().fullscreenChatDock).toBe('input')

    uiStore.getState().setFullscreenChatDock('s1', 'panel')
    expect(panel().fullscreenChatDock).toBe('panel')

    uiStore.getState().setFullscreenChatDock('s1', 'expanded')
    expect(panel().fullscreenChatDock).toBe('expanded')

    uiStore.getState().setBrowserFullscreen('s1', false)
    expect(panel()).toMatchObject({ browserFullscreen: false, fullscreenChatDock: 'input' })

    uiStore.getState().setBrowserFullscreen('s1', true)
    expect(panel().fullscreenChatDock).toBe('input')
  })
})

describe('conversation settings edits', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const session: SessionHeader = {
    id: 's1',
    name: 'Pricing',
    type: 'chat',
    settings: { temperature: 0.3, topP: 0.9 },
  }

  it('commits header fields and system prompts through their row commands', async () => {
    const updateHeader = vi.spyOn(rendererApplication.sessions, 'updateSessionHeader').mockResolvedValue(session)
    const setPrompt = vi.spyOn(rendererApplication.sessions, 'setSessionSystemPrompt').mockResolvedValue(session)
    const { result } = renderHook(() => usePersistedSessionEdit(session))

    await result.current({ settings: { temperature: undefined, stream: false }, name: ' Plans ' })
    expect(setPrompt).not.toHaveBeenCalled()
    const headerUpdater = updateHeader.mock.calls[0][1] as (header: SessionHeader) => SessionHeader
    expect(headerUpdater(session)).toEqual({ ...session, name: 'Plans', settings: { topP: 0.9, stream: false } })

    await result.current({ systemPrompt: ' Answer in French. ' })
    expect(updateHeader).toHaveBeenCalledTimes(1)
    expect(setPrompt).toHaveBeenCalledWith('s1', 'Answer in French.')

    await result.current({ name: 'French', systemPrompt: 'Translate.' })
    expect(updateHeader).toHaveBeenCalledTimes(2)
    expect(setPrompt).toHaveBeenLastCalledWith('s1', 'Translate.')
  })

  it('propagates a failed header save to the settings controls', async () => {
    vi.spyOn(rendererApplication.sessions, 'updateSessionHeader').mockRejectedValue(new Error('Disk full'))
    const { result } = renderHook(() => usePersistedSessionEdit(session))
    await expect(result.current({ settings: { stream: false } })).rejects.toThrow('Disk full')
  })
})
