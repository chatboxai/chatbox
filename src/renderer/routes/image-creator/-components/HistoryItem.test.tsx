/** @vitest-environment jsdom */
import { MantineProvider } from '@mantine/core'
import type { ImageGeneration } from '@shared/types'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('@/hooks/useScreenChange', () => ({ useIsSmallScreen: () => true }))
vi.mock('@/hooks/useBlob', () => ({ useBlob: () => ({ data: undefined, isError: false }) }))
vi.mock('@/components/ui/tooltip', () => ({ AppTooltip: ({ children }: { children: ReactNode }) => children }))

import { HistoryItem } from './HistoryItem'

const record: ImageGeneration = {
  id: 'failed-record',
  prompt: 'A crowded night market in the rain',
  referenceImages: [],
  generatedImages: [],
  createdAt: 1,
  model: { provider: 'chatbox-ai', modelId: 'image-model' },
  status: 'error',
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  }))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function renderMobileItem(onClick = vi.fn()) {
  render(
    <MantineProvider>
      <HistoryItem
        record={record}
        isActive={false}
        isMobile
        modelDisplayName="Image"
        onClick={onClick}
        onDelete={vi.fn()}
      />
    </MantineProvider>
  )
  return onClick
}

describe('small-screen history item', () => {
  it('labels a failed record in text, not only with a red icon', () => {
    renderMobileItem()
    expect(screen.getByText('Failed')).toBeTruthy()
  })

  it('opens the delete menu on a touch long press without opening the record', () => {
    const onClick = renderMobileItem()
    const tile = screen.getByRole('button', { name: record.prompt })
    fireEvent.pointerDown(tile, { pointerType: 'touch', clientX: 10, clientY: 10 })
    act(() => {
      vi.advanceTimersByTime(500)
    })
    fireEvent.pointerUp(tile, { pointerType: 'touch' })
    fireEvent.click(tile)
    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(onClick).not.toHaveBeenCalled()
    expect(screen.getByText('Delete')).toBeTruthy()
  })

  it('treats a short tap as opening the record', () => {
    const onClick = renderMobileItem()
    const tile = screen.getByRole('button', { name: record.prompt })
    fireEvent.pointerDown(tile, { pointerType: 'touch', clientX: 10, clientY: 10 })
    act(() => {
      vi.advanceTimersByTime(200)
    })
    fireEvent.pointerUp(tile, { pointerType: 'touch' })
    fireEvent.click(tile)
    expect(onClick).toHaveBeenCalledOnce()
    expect(screen.queryByText('Delete')).toBeNull()
  })
})
