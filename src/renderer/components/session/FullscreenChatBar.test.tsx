// @vitest-environment jsdom

import { MantineProvider } from '@mantine/core'
import { TestId } from '@shared/automation/testids'
import { cleanup, fireEvent, render } from '@testing-library/react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clampFloatingChatHeight,
  FloatingChatHeightHandle,
  FullscreenChatBar,
  type FullscreenChatBarProps,
} from './FullscreenChatBar'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/components/ui/tooltip', () => ({ AppTooltip: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/components/common/IconButton', () => ({
  ICON_SIZE: { inline: 16 },
  ICON_STROKE_WIDTH: 1.8,
  IconButton: ({
    onClick,
    'aria-label': label,
    'data-testid': testId,
  }: ButtonHTMLAttributes<HTMLButtonElement> & { 'data-testid'?: string }) => (
    <button type="button" onClick={onClick} aria-label={label} data-testid={testId} />
  ),
}))

function renderBar(overrides: Partial<FullscreenChatBarProps> = {}) {
  const props: FullscreenChatBarProps = {
    dockMode: 'panel',
    activity: 'idle',
    hasPendingAction: false,
    sessionTitle: 'Overleaf Paper',
    onDockModeChange: vi.fn(),
    onExitFullscreen: vi.fn(),
    ...overrides,
  }
  const view = render(
    <MantineProvider>
      <FullscreenChatBar {...props} />
    </MantineProvider>
  )
  return { ...view, props }
}

describe('FullscreenChatBar', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('renders panel header controls to enlarge, switch to side-by-side layout, or collapse to input', () => {
    const { getByTestId, props } = renderBar({ dockMode: 'panel' })
    const bar = getByTestId(TestId.sessionPanel.fullscreenChatBar)
    expect(bar.getAttribute('data-dock-mode')).toBe('panel')
    expect(bar.textContent).toContain('Overleaf Paper')

    fireEvent.click(getByTestId(TestId.sessionPanel.fullscreenChatExpand))
    expect(props.onDockModeChange).toHaveBeenLastCalledWith('expanded')

    fireEvent.click(getByTestId(TestId.sessionPanel.fullscreenChatCollapse))
    expect(props.onDockModeChange).toHaveBeenLastCalledWith('input')

    fireEvent.click(getByTestId(TestId.sessionPanel.fullscreenChatSplitLayout))
    expect(props.onExitFullscreen).toHaveBeenCalledOnce()
  })

  it('restores panel size from expanded mode', () => {
    const { getByTestId, props } = renderBar({ dockMode: 'expanded' })
    const expandButton = getByTestId(TestId.sessionPanel.fullscreenChatExpand)
    expect(expandButton.getAttribute('aria-label')).toBe('Restore chat panel size')

    fireEvent.click(expandButton)
    expect(props.onDockModeChange).toHaveBeenLastCalledWith('panel')
  })

  it('prioritizes waiting-for-approval and generating states in the panel header', () => {
    const pending = renderBar({ dockMode: 'panel', hasPendingAction: true, activity: 'waiting' })
    expect(pending.getByTestId(TestId.sessionPanel.fullscreenChatBar).textContent).toContain('Waiting for approval')
    cleanup()

    const generating = renderBar({ dockMode: 'panel', activity: 'generating' })
    expect(generating.getByTestId(TestId.sessionPanel.fullscreenChatBar).textContent).toContain('Generating...')
  })
})

describe('FloatingChatHeightHandle', () => {
  afterEach(cleanup)

  it('keeps the panel usable when a short viewport grows again', () => {
    const shortHeight = clampFloatingChatHeight(400, 200)
    expect(shortHeight).toBe(200)
    expect(clampFloatingChatHeight(shortHeight, 600)).toBe(280)
  })

  it('resizes only for the pointer that started the drag, until capture is lost', () => {
    const onResize = vi.fn()
    const { getByRole } = render(<FloatingChatHeightHandle height={400} maxHeight={600} onResize={onResize} />)
    const edge = getByRole('separator')
    Object.assign(edge, { setPointerCapture: vi.fn(), hasPointerCapture: () => true })
    const pointer = (type: string, pointerId: number, y: number) => {
      const event = new MouseEvent(type, { bubbles: true, clientY: y, buttons: 1 })
      fireEvent(edge, Object.assign(event, { pointerId, isPrimary: pointerId === 1 }))
    }
    pointer('pointerdown', 1, 150)
    pointer('pointerdown', 2, 50)
    pointer('pointermove', 2, 40)
    expect(onResize).not.toHaveBeenCalled()
    pointer('lostpointercapture', 2, 40)
    pointer('pointermove', 1, 120)
    expect(onResize).toHaveBeenCalledWith(430)
    pointer('lostpointercapture', 1, 120)
    pointer('pointermove', 1, 100)
    expect(onResize).toHaveBeenCalledTimes(1)
  })

  it.each([
    { height: 400, maxHeight: 600, key: 'ArrowUp', expected: 416 },
    { height: 400, maxHeight: 405, key: 'ArrowUp', expected: 405 },
    { height: 290, maxHeight: 600, key: 'ArrowDown', expected: 280 },
    { height: 200, maxHeight: 200, key: 'ArrowDown', expected: 200 },
  ])('adjusts $height with $key to $expected within the available space', ({ height, maxHeight, key, expected }) => {
    const onResize = vi.fn()
    const view = render(<FloatingChatHeightHandle height={height} maxHeight={maxHeight} onResize={onResize} />)
    const edge = view.getByRole('separator', { name: 'Resize panel' })
    expect(edge.getAttribute('aria-valuenow')).toBe(String(height))
    fireEvent.keyDown(edge, { key })
    expect(onResize).toHaveBeenCalledWith(expected)
  })
})
