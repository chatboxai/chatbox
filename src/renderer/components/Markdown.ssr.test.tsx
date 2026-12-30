// @vitest-environment jsdom

import ReactDOMServer from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/platform', () => ({
  default: {
    type: 'desktop',
    exporter: { exportByUrl: vi.fn(), exportImageFile: vi.fn() },
  },
}))

vi.mock('./Artifact', () => ({
  isRenderableCodeLanguage: () => false,
}))

import Markdown from './Markdown'

describe('Markdown server rendering', () => {
  it('keeps image rendering available to HTML exports without client providers', () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <Markdown>{'![Exported image](https://example.com/exported.png)'}</Markdown>
    )

    expect(html).toContain('src="https://example.com/exported.png"')
    expect(html).toContain('alt="Exported image"')
  })

  it.each([
    ['- سلام\n- Hello', 'ul', 'rtl', 'ltr'],
    ['1. Hello\n\n2. **درود**', 'ol', 'ltr', 'rtl'],
  ])('keeps list markers with their own text in %s', (source, tag, first, second) => {
    const root = document.createElement('div')
    root.innerHTML = ReactDOMServer.renderToStaticMarkup(<Markdown>{source}</Markdown>)
    const list = root.querySelector(tag)
    expect(list?.getAttribute('dir')).toBe(first)
    expect(Array.from(list?.children ?? [], (item) => item.getAttribute('dir'))).toEqual([first, second])
  })
})
