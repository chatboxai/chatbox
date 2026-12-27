// @vitest-environment jsdom
import type { KbCitationSnapshot } from '@chatbox/core/knowledge-base/citations'
import { MantineProvider } from '@mantine/core'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const showModalMock = vi.hoisted(() => vi.fn())

vi.mock('@ebay/nice-modal-react', () => ({
  default: {
    show: showModalMock,
  },
}))

vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>()
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string) => key,
    }),
  }
})

import Markdown from '../Markdown'

const sampleSnapshot: KbCitationSnapshot = {
  kbId: 2,
  kbName: 'Product Docs',
  fileId: 7,
  filename: 'manual.pdf',
  chunkIndex: 4,
  text: 'Hardware reset takes 10 seconds.',
  sectionPath: 'Troubleshooting > Reset',
  pageStart: 8,
  matchSource: 'hybrid',
}

describe('Markdown knowledge base citations', () => {
  beforeAll(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    })
  })

  beforeEach(() => {
    showModalMock.mockReset()
  })

  afterEach(() => {
    cleanup()
  })

  it('renders verified kb citation links as clickable pills and opens the centered viewer modal', () => {
    const citations = new Map<string, KbCitationSnapshot>([
      ['2:7:4', sampleSnapshot],
      ['*:7:4', sampleSnapshot],
    ])

    render(
      <MantineProvider>
        <Markdown kbCitations={citations}>{'See [manual.pdf](kb:2/7/4) for details.'}</Markdown>
      </MantineProvider>
    )

    const pill = screen.getByTestId('kb-citation-pill')
    expect(pill.textContent).toContain('manual.pdf')
    expect(pill.textContent).toContain('#4')

    fireEvent.click(pill)
    expect(showModalMock).toHaveBeenCalledWith('kb-citation-viewer', { snapshot: sampleSnapshot })
  })

  it('degrades hallucinated kb links that are missing from tool results into inert plain text', () => {
    const citations = new Map<string, KbCitationSnapshot>([['2:7:4', sampleSnapshot]])

    const { container } = render(
      <MantineProvider>
        <Markdown kbCitations={citations}>{'Hallucinated [fake.pdf](kb:9/99/1) reference.'}</Markdown>
      </MantineProvider>
    )

    expect(screen.queryByTestId('kb-citation-pill')).toBeNull()
    expect(container.querySelector('a')).toBeNull()
    expect(container.textContent).toContain('Hallucinated fake.pdf reference.')
  })

  it('keeps rendered blocks mounted when the citation map changes', () => {
    const markdown = '| a |\n| - |\n| 1 |\n\nSee [manual.pdf](kb:2/7/4).'
    const { container, rerender } = render(
      <MantineProvider>
        <Markdown kbCitations={new Map()}>{markdown}</Markdown>
      </MantineProvider>
    )
    const table = container.querySelector('table')
    expect(table).not.toBeNull()
    expect(screen.queryByTestId('kb-citation-pill')).toBeNull()

    rerender(
      <MantineProvider>
        <Markdown kbCitations={new Map([['2:7:4', sampleSnapshot]])}>{markdown}</Markdown>
      </MantineProvider>
    )

    expect(screen.getByTestId('kb-citation-pill')).toBeTruthy()
    expect(container.querySelector('table')).toBe(table)
  })

  it('degrades malformed kb: links into plain text instead of clickable anchors', () => {
    const { container } = render(
      <MantineProvider>
        <Markdown>{'Broken [bad.pdf](kb:0/invalid) link.'}</Markdown>
      </MantineProvider>
    )

    expect(screen.queryByTestId('kb-citation-pill')).toBeNull()
    expect(container.querySelector('a')).toBeNull()
    expect(container.textContent).toContain('Broken bad.pdf link.')
  })
})
