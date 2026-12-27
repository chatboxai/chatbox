/** @vitest-environment jsdom */
import { MantineProvider } from '@mantine/core'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key }),
}))

import { ErrorNoticeDetails } from './ErrorNotice'

function stubTextWidth(scrollWidth: number, clientWidth: number) {
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(scrollWidth)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(clientWidth)
}

function renderDetails(text: string, summary?: string) {
  return render(
    <MantineProvider>
      <ErrorNoticeDetails text={text} summary={summary} />
    </MantineProvider>
  )
}

beforeEach(() => {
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
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('ErrorNoticeDetails', () => {
  it('keeps a short line that fits as one folded row with no toggle', () => {
    stubTextWidth(200, 300)
    renderDetails('Task ID: qa-task-91c2')
    const line = screen.getByText('Task ID: qa-task-91c2')
    expect(line.className).toMatch(/detailTextFolded/)
    expect(line.parentElement?.className).toMatch(/detailsFolded/)
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
  })

  it('offers the toggle when a short line is wider than the block', () => {
    stubTextWidth(420, 300)
    renderDetails('Task ID: qa-task-91c2-very-long-identifier')
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    const line = screen.getByText('Task ID: qa-task-91c2-very-long-identifier')
    expect(line.className).not.toMatch(/detailTextFolded/)
    expect(line.parentElement?.className).not.toMatch(/detailsFolded/)
    expect(screen.getByRole('button', { name: 'Show less' })).toBeTruthy()
  })

  it('folds structured text to a flattened preview until expanded', () => {
    stubTextWidth(200, 300)
    const body = '{\n  "error": {\n    "message": "mock unauthorized"\n  }\n}'
    renderDetails(body)
    expect(screen.getByText('{ "error": { "message": "mock unauthorized" } }')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
    expect(screen.getByText(/"message": "mock unauthorized"/).textContent).toBe(body)
  })
})
