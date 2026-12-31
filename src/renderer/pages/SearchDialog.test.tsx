// @vitest-environment jsdom

import type { SessionSearchHit, SessionSearchOptions, SessionSearchResult } from '@chatbox/core/application/session'
import { TestId } from '@shared/automation/testids'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import type React from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { render } from '@/test-utils'

const mocks = vi.hoisted(() => ({
  open: false,
  scope: 'global',
  currentSessionId: 'current' as string | null,
  hidePrompt: false,
  searchSessions: vi.fn(),
  setOpen: vi.fn(),
  openSearch: vi.fn(),
  switchSession: vi.fn(),
  prepareTarget: vi.fn(),
}))

globalThis.ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Element.prototype.scrollIntoView = vi.fn()

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: vi.fn() },
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('@/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/navigation')>()),
  useRouteSessionId: () => mocks.currentSessionId,
}))
vi.mock('@/hooks/useScreenChange', () => ({ useIsSmallScreen: () => false }))
vi.mock('@/stores/uiStore', () => ({
  uiStore: {
    getState: () => ({ transcriptNavigation: { sessionId: mocks.currentSessionId, openSearch: mocks.openSearch } }),
  },
  useUIStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      searchDialogScope: mocks.open ? mocks.scope : null,
      setSearchDialogScope: mocks.setOpen,
    }),
}))
vi.mock('@/stores/sessionHelpers', () => ({ searchSessions: mocks.searchSessions }))
vi.mock('@/stores/settingsStore', () => ({
  useSettingsStore: (selector: (state: { hideSystemPromptMessage: boolean }) => unknown) =>
    selector({ hideSystemPromptMessage: mocks.hidePrompt }),
}))
vi.mock('@/stores/session/crud', () => ({ switchCurrentSession: mocks.switchSession }))
vi.mock('@/stores/session-search-target', () => ({ prepareSessionSearchTarget: mocks.prepareTarget }))
vi.mock('@/components/common/Mark', () => ({ default: ({ children }: { children: React.ReactNode }) => children }))

import SearchDialog from './SearchDialog'

function result(...hits: SessionSearchHit[]): SessionSearchResult {
  return { hits, failedSessionIds: [], limitReached: false }
}
function hit(preview: string, sessionId = 'current', messageId = preview) {
  return { sessionId, sessionName: `Chat ${sessionId}`, messageId, role: 'user' as const, preview }
}
function deferredSearch() {
  let resolve!: (value: SessionSearchResult) => void
  const promise = new Promise<SessionSearchResult>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
function search(query: string) {
  const input = screen.getByTestId(TestId.session.searchInput)
  fireEvent.input(input, { target: { value: query } })
  fireEvent.keyDown(input, { key: 'Enter' })
}
function options(call = 0): SessionSearchOptions {
  return mocks.searchSessions.mock.calls[call][1]
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.open = true
  mocks.scope = 'global'
  mocks.currentSessionId = 'current'
  mocks.hidePrompt = false
  mocks.searchSessions.mockReset()
  mocks.searchSessions.mockResolvedValue(result())
})

describe('SearchDialog', () => {
  test('does not hide the application from assistive technology while closed', () => {
    mocks.open = false
    const appRoot = document.createElement('div')
    document.body.appendChild(appRoot)
    const { unmount } = render(<SearchDialog />, { container: appRoot })
    expect(appRoot.getAttribute('aria-hidden')).toBeNull()
    unmount()
    appRoot.remove()
  })

  test('offers a clickable global action on the new chat page', async () => {
    mocks.currentSessionId = null
    render(<SearchDialog />)
    expect(screen.queryByTestId(TestId.session.searchCurrent)).toBeNull()
    const action = screen.getByTestId(TestId.session.searchAll)
    fireEvent.click(action)
    expect(mocks.searchSessions).not.toHaveBeenCalled()
    fireEvent.input(screen.getByTestId(TestId.session.searchInput), { target: { value: ' global ' } })
    fireEvent.click(action)
    await screen.findByText('No results found')
    expect(mocks.searchSessions).toHaveBeenCalledExactlyOnceWith('global', expect.anything())
    expect(options().sessionId).toBeUndefined()
  })

  test.each(['click', 'enter'])('limits menu search to messages in this chat via %s', async (method) => {
    mocks.scope = 'current-session'
    mocks.searchSessions.mockResolvedValue(
      result(
        { ...hit('question'), role: 'user' },
        { ...hit('response'), role: 'assistant' },
        { ...hit('instruction'), role: 'system' },
        { ...hit('output'), role: 'tool' }
      )
    )
    render(<SearchDialog />)
    const input = screen.getByPlaceholderText('Search in Current Conversation...')
    expect(input.getAttribute('enterkeyhint')).toBe('search')
    expect(screen.queryByTestId(TestId.session.searchAll)).toBeNull()
    fireEvent.input(input, { target: { value: '  needle  ' } })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
    expect(mocks.searchSessions).not.toHaveBeenCalled()
    if (method === 'click') fireEvent.click(screen.getByTestId(TestId.session.searchCurrent))
    else fireEvent.keyDown(input, { key: 'Enter' })
    await screen.findByText('response')
    expect(mocks.searchSessions).toHaveBeenCalledExactlyOnceWith(
      'needle',
      expect.objectContaining({
        sessionId: 'current',
        includeSessionTitle: false,
      })
    )
    expect(screen.queryByText(/Chat current/)).toBeNull()
    expect(screen.getAllByTestId(TestId.session.searchResult).map((item) => item.textContent)).toEqual([
      'Userquestion',
      'Assistantresponse',
      'Systeminstruction',
      'Tooloutput',
    ])
  })

  test('resets global hits before reopening from the conversation menu', async () => {
    mocks.searchSessions.mockResolvedValue(result({ ...hit('other match', 'other'), role: 'assistant' }))
    const view = render(<SearchDialog />)
    search('other')
    await screen.findByText('other match')
    expect(screen.getByText(/Chat other/)).toBeTruthy()
    mocks.open = false
    view.rerender(<SearchDialog />)
    mocks.open = true
    mocks.scope = 'current-session'
    view.rerender(<SearchDialog />)
    expect(screen.queryByText('other match')).toBeNull()
    expect(screen.getByTestId(TestId.session.searchCurrent)).toBeTruthy()
    expect(screen.queryByTestId(TestId.session.searchAll)).toBeNull()
  })

  test.each(['all', 'current-session'])(
    'drops unavailable actions when leaving the conversation in %s scope',
    (scope) => {
      mocks.scope = scope
      const view = render(<SearchDialog />)
      mocks.currentSessionId = null
      view.rerender(<SearchDialog />)
      expect(screen.queryByTestId(TestId.session.searchCurrent)).toBeNull()
      if (scope === 'all') expect(screen.getByTestId(TestId.session.searchAll)).toBeTruthy()
      else {
        expect(screen.queryByRole('dialog')).toBeNull()
        expect(mocks.setOpen).toHaveBeenCalledWith(null)
      }
    }
  )

  test('retains both actions from the conversation sidebar', async () => {
    mocks.searchSessions.mockResolvedValue(result(hit('matching message')))
    mocks.scope = 'all'
    render(<SearchDialog />)
    expect(screen.getByTestId(TestId.session.searchCurrent)).toBeTruthy()
    expect(screen.getByTestId(TestId.session.searchAll)).toBeTruthy()
    fireEvent.input(screen.getByTestId(TestId.session.searchInput), { target: { value: 'matching' } })
    fireEvent.click(screen.getByTestId(TestId.session.searchCurrent))
    await screen.findByText(/Chat current/)
    expect(options()).toMatchObject({ sessionId: 'current', includeSessionTitle: true })
  })

  test('replaces progressive snapshots and displays partial results while searching', async () => {
    const pending = deferredSearch()
    mocks.searchSessions.mockReturnValue(pending.promise)
    render(<SearchDialog />)
    search('needle')
    expect(screen.getByRole('status')).toBeTruthy()
    act(() => options().onProgress?.(result(hit('first'))))
    expect(screen.getByText('first')).toBeTruthy()
    expect(screen.getByRole('status')).toBeTruthy()
    act(() => options().onProgress?.(result(hit('second'))))
    expect(screen.queryByText('first')).toBeNull()
    expect(screen.getByText('second')).toBeTruthy()
    await act(async () => pending.resolve(result(hit('second'))))
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getAllByText('second')).toHaveLength(1)
  })

  test('cancels superseded searches and ignores their late progress and completion', async () => {
    const first = deferredSearch()
    const second = deferredSearch()
    mocks.searchSessions.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    render(<SearchDialog />)
    search('first query')
    const firstOptions = options()
    search('second query')
    expect(firstOptions.signal?.aborted).toBe(true)
    act(() => firstOptions.onProgress?.(result(hit('stale progress'))))
    await act(async () => first.resolve(result(hit('stale completion'))))
    expect(screen.queryByText('stale progress')).toBeNull()
    expect(screen.queryByText('stale completion')).toBeNull()
    expect(screen.getByRole('status')).toBeTruthy()
    await act(async () => second.resolve(result(hit('fresh result'))))
    expect(screen.getByText('fresh result')).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
  })

  test('aborts on input changes, dialog close, and unmount', () => {
    mocks.searchSessions.mockReturnValue(new Promise(() => {}))
    const view = render(<SearchDialog />)
    search('first')
    fireEvent.input(screen.getByTestId(TestId.session.searchInput), { target: { value: 'editing' } })
    expect(options().signal?.aborted).toBe(true)
    search('second')
    mocks.open = false
    view.rerender(<SearchDialog />)
    expect(options(1).signal?.aborted).toBe(true)
    mocks.open = true
    view.rerender(<SearchDialog />)
    search('third')
    view.unmount()
    expect(options(2).signal?.aborted).toBe(true)
  })

  test('passes prompt visibility to the service and opens a current-session hit', async () => {
    mocks.hidePrompt = true
    mocks.searchSessions.mockResolvedValue(result(hit('visible hit')))
    render(<SearchDialog />)
    search('visible')
    await screen.findByText('visible hit')
    expect(options().hideSystemPromptMessage).toBe(true)
    fireEvent.click(screen.getByText('visible hit'))
    expect(mocks.openSearch).toHaveBeenCalledWith('visible hit')
    expect(mocks.switchSession).not.toHaveBeenCalled()
    expect(mocks.setOpen).toHaveBeenCalledWith(null)
  })

  test('prepares a message target before switching to another conversation', async () => {
    mocks.searchSessions.mockResolvedValue(result(hit('other hit', 'other', 'message')))
    render(<SearchDialog />)
    search('other')
    fireEvent.click(await screen.findByText('other hit'))
    expect(mocks.prepareTarget).toHaveBeenCalledWith('other', 'message')
    expect(mocks.switchSession).toHaveBeenCalledWith('other')
    expect(mocks.prepareTarget.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.switchSession.mock.invocationCallOrder[0]
    )
  })

  test('opens a title-only match without a message target', async () => {
    mocks.searchSessions.mockResolvedValue(
      result({ sessionId: 'other', sessionName: 'Other', preview: 'Title result' })
    )
    render(<SearchDialog />)
    search('Title')
    const title = await screen.findByText('Title result')
    expect(screen.getByText('Title')).toBeTruthy()
    fireEvent.click(title)
    expect(mocks.prepareTarget).not.toHaveBeenCalled()
    expect(mocks.switchSession).toHaveBeenCalledWith('other')
  })

  test('retries a failed current conversation search without editing the query', async () => {
    mocks.scope = 'current-session'
    mocks.searchSessions.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce(result(hit('recovered')))
    render(<SearchDialog />)
    search('needle')
    await screen.findByText('Retry')
    fireEvent.keyDown(screen.getByTestId(TestId.session.searchInput), { key: 'Enter' })
    await screen.findByText('recovered')
    expect(mocks.searchSessions).toHaveBeenLastCalledWith('needle', expect.objectContaining({ sessionId: 'current' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('keeps readable results visible when some conversations fail', async () => {
    mocks.searchSessions.mockResolvedValue({ ...result(hit('readable')), failedSessionIds: ['broken'] })
    render(<SearchDialog />)
    search('readable')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Error'))
    expect(screen.getByText('readable')).toBeTruthy()
    expect(screen.queryByText('No results found')).toBeNull()
    mocks.searchSessions.mockResolvedValue(result(hit('retried')))
    fireEvent.click(screen.getByText('Retry'))
    await screen.findByText('retried')
    expect(options(1).sessionId).toBeUndefined()
  })
})
