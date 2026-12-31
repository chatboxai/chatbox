// @vitest-environment jsdom

import { MantineProvider } from '@mantine/core'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { getDefaultStore } from 'jotai'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { overlayStackAtom } from '@/components/layout/Overlay'
import { bindRouter, getRouter, getSettingsSearchParam, navigateToCopilots, navigateToDynamicPath } from '@/navigation'
import type { AppRouter } from '@/router'
import { RouteComponent } from './route'

const layout = vi.hoisted(() => ({ small: false }))

vi.mock('@/hooks/useScreenChange', () => ({ useIsSmallScreen: () => layout.small }))
vi.mock('@/hooks/useCopilots', () => ({ useMyCopilots: () => ({}) }))
vi.mock('./-components/copilotActions', () => ({ openCopilotEditor: vi.fn() }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/components/layout/Page', () => ({
  default: ({ left, title, right }: { left?: ReactNode; title: ReactNode; right?: ReactNode }) => (
    <header>
      {left}
      {title}
      {right}
    </header>
  ),
}))

async function openFrom(path: string) {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  const root = createRootRoute()
  const copilots = createRoute({ getParentRoute: () => root, path: 'copilots', component: RouteComponent })
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: '/' }),
      createRoute({ getParentRoute: () => root, path: 'session/$sessionId' }),
      copilots.addChildren([createRoute({ getParentRoute: () => copilots, path: 'search' })]),
    ]),
  })
  bindRouter(router as unknown as AppRouter)
  await router.load()
  render(
    <MantineProvider env="test">
      <RouterProvider router={router} />
    </MantineProvider>
  )
  await act(async () => {
    await navigateToCopilots()
  })
  return () => router.state.location.pathname
}

afterEach(() => {
  cleanup()
  getDefaultStore().set(overlayStackAtom, [])
  vi.unstubAllGlobals()
  layout.small = false
})

describe('leaving My Copilots', () => {
  it('returns to the original chat after a search and a breadcrumb click', async () => {
    const path = await openFrom('/session/second')
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'example' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.click(await screen.findByRole('button', { name: 'My Copilots' }))
    await waitFor(() => expect(path()).toBe('/copilots'))
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(path()).toBe('/session/second'))
  })

  it('lets search handle Escape before using Escape to return to the chat', async () => {
    const path = await openFrom('/session/second')
    const input = screen.getByRole<HTMLInputElement>('textbox')
    fireEvent.change(input, { target: { value: 'example' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input.value).toBe('')
    expect(path()).toBe('/copilots')
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(path()).toBe('/session/second'))
  })

  it('leaves Escape to the editor and preserves the chat across the settings modal', async () => {
    const path = await openFrom('/session/second')
    act(() => {
      getDefaultStore().set(overlayStackAtom, ['editor'])
    })
    expect(fireEvent.keyDown(window, { key: 'Escape' })).toBe(true)
    act(() => {
      getDefaultStore().set(overlayStackAtom, [])
    })
    expect(fireEvent.keyDown(window, { key: 'Escape', isComposing: true })).toBe(true)
    const settingsPath = () => getSettingsSearchParam(getRouter().state.location.search)
    act(() => {
      navigateToDynamicPath({ to: path(), search: { settings: '/settings/chat' }, mask: { to: '/settings' } })
    })
    await waitFor(() => expect(settingsPath()).toBe('/settings/chat'))
    act(() => {
      navigateToDynamicPath({ to: path(), search: {} })
    })
    await waitFor(() => expect(settingsPath()).toBeUndefined())
    expect(path()).toBe('/copilots')
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(path()).toBe('/session/second'))
  })

  it('returns home when opened without a chat', async () => {
    const path = await openFrom('/')
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() => expect(path()).toBe('/'))
  })

  it('keeps the small-screen header and search back action', async () => {
    layout.small = true
    const path = await openFrom('/session/second')
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Search copilots...' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Exit search' }))
    await screen.findByRole('button', { name: 'Search copilots...' })
    expect(path()).toBe('/copilots')
  })
})
