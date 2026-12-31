// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { MantineProvider } from '@mantine/core'
import postcss from 'postcss'
import type { ReactNode } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@/test-utils'
import type { StreamHighlighter } from '../packages/shiki'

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

const {
  openViewer,
  sandboxPersistArtifact,
  sandboxExportFile,
  highlight,
  highlightSync,
  preloadLanguage,
  canStreamHighlight,
  createStreamHighlighter,
} = vi.hoisted(() => ({
  openViewer: vi.fn(),
  sandboxPersistArtifact: vi.fn(),
  sandboxExportFile: vi.fn(),
  highlight: vi.fn(async () => '<pre class="shiki"><code>highlighted async</code></pre>'),
  highlightSync: vi.fn((): string | null => '<pre class="shiki"><code>highlighted sync</code></pre>'),
  preloadLanguage: vi.fn(async () => {}),
  canStreamHighlight: vi.fn((_language: string) => false),
  createStreamHighlighter: vi.fn((_language: string, _theme: string): StreamHighlighter | null => null),
}))

vi.mock('@/platform', () => ({
  default: {
    type: 'desktop',
    exporter: { exportByUrl: vi.fn(), exportImageFile: vi.fn() },
    sandboxPersistArtifact,
    sandboxExportFile,
  },
}))

vi.mock('@/utils/track', () => ({ trackEvent: vi.fn() }))

vi.mock('../packages/shiki', () => ({
  highlight,
  highlightSync,
  preloadLanguage,
  canStreamHighlight,
  createStreamHighlighter,
}))

vi.mock('./Artifact', () => ({
  isRenderableCodeLanguage: () => false,
}))

vi.mock('react-photoswipe-gallery', () => ({
  Gallery: ({
    children,
    uiElements,
  }: {
    children: ReactNode
    uiElements?: Array<{ name: string; ariaLabel?: string }>
  }) => (
    <div
      data-testid="image-viewer"
      data-download-label={uiElements?.find((element) => element.name === 'custom-download-button')?.ariaLabel}
    >
      {children}
    </div>
  ),
  Item: ({
    children,
    original,
    width,
    height,
  }: {
    children: (props: { ref: () => void; open: typeof openViewer; close: () => void }) => ReactNode
    original?: string
    width?: number
    height?: number
  }) => (
    <span data-testid="image-viewer-item" data-original={original} data-width={width} data-height={height}>
      {children({ ref: vi.fn(), open: openViewer, close: vi.fn() })}
    </span>
  ),
}))

import { uiStore } from '@/stores/uiStore'
import Markdown, { BlockCodeCollapsedStateProvider } from './Markdown'

afterEach(() => {
  cleanup()
  uiStore.getState().setCodeBlockWrap(false)
  openViewer.mockReset()
  sandboxPersistArtifact.mockReset()
  sandboxExportFile.mockReset()
  highlight.mockClear()
  highlightSync.mockClear()
  preloadLanguage.mockClear()
  canStreamHighlight.mockReset().mockReturnValue(false)
  createStreamHighlighter.mockReset().mockReturnValue(null)
})

describe('Markdown code wrapping', () => {
  const content = (source: string, generating = false, hiddenCodeActions = false) => (
    <MantineProvider>
      <BlockCodeCollapsedStateProvider>
        <Markdown generating={generating} hiddenCodeActions={hiddenCodeActions}>
          {source}
        </Markdown>
      </BlockCodeCollapsedStateProvider>
    </MantineProvider>
  )

  it('remembers the last wrap choice for untoggled code blocks without re-highlighting', () => {
    render(content('```js\nconst first = 1\n```\n\n```js\nconst second = 2\n```'))
    const buttons = screen.getAllByRole('button', { name: 'Auto wrap' })
    const calls = highlightSync.mock.calls.length
    expect(buttons[0].getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(buttons[0])
    expect(buttons[0].getAttribute('aria-pressed')).toBe('true')
    expect(buttons[0].closest('.code-block-container')?.getAttribute('data-wrap-code')).toBe('true')
    expect(buttons[1].getAttribute('aria-pressed')).toBe('true')
    expect(uiStore.getState().codeBlockWrap).toBe(true)
    expect(highlightSync.mock.calls.length).toBe(calls)
    fireEvent.click(buttons[1])
    expect(buttons[1].getAttribute('aria-pressed')).toBe('false')
    expect(buttons[0].getAttribute('aria-pressed')).toBe('true')
    expect(uiStore.getState().codeBlockWrap).toBe(false)
  })

  it('starts new code blocks with the remembered wrap choice', () => {
    uiStore.getState().setCodeBlockWrap(true)
    render(content('```js\nconst first = 1\n```'))
    const button = screen.getByRole('button', { name: 'Auto wrap' })
    expect(button.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(button)
    expect(button.getAttribute('aria-pressed')).toBe('false')
    expect(uiStore.getState().codeBlockWrap).toBe(false)
  })

  it('keeps wrapping enabled as streaming code grows and becomes highlighted', () => {
    const view = render(content('```js\nconst first = 1', true))
    fireEvent.click(screen.getByRole('button', { name: 'Auto wrap' }))
    view.rerender(content('```js\nconst first = 123456', true))
    expect(screen.getByRole('button', { name: 'Auto wrap' }).getAttribute('aria-pressed')).toBe('true')
    view.rerender(content('```js\nconst first = 123456\n```'))
    expect(screen.getByRole('button', { name: 'Auto wrap' }).getAttribute('aria-pressed')).toBe('true')
    expect(highlightSync).toHaveBeenCalledWith('const first = 123456\n', 'js', expect.any(String))
  })

  it('respects hidden code actions', () => {
    render(content('```js\nconst first = 1\n```', false, true))
    expect(screen.queryByRole('button', { name: 'Auto wrap' })).toBeNull()
  })
})

describe('Markdown code block language', () => {
  it.each([
    ['c++', 'c++', 'C++'],
    ['C#', 'C#', 'C#'],
    ['f#', 'f#', 'F#'],
    ['ts{1,3}', 'ts', 'TS'],
    ['python:main.py', 'python', 'PYTHON'],
  ])('resolves the %s fence to %s with label %s', (fence, language, label) => {
    render(
      <MantineProvider>
        <BlockCodeCollapsedStateProvider>
          <Markdown>{`\`\`\`${fence}\nanswer = 42\n\`\`\``}</Markdown>
        </BlockCodeCollapsedStateProvider>
      </MantineProvider>
    )

    expect(highlightSync).toHaveBeenCalledWith('answer = 42\n', language, expect.any(String))
    expect(screen.getByText(label)).toBeTruthy()
  })
})

describe('Markdown tables', () => {
  it('wraps tables in a horizontal scroll box', () => {
    const view = render(
      <MantineProvider>
        <Markdown>{'| A | B |\n| --- | --- |\n| 1 | 2 |'}</Markdown>
      </MantineProvider>
    )
    const table = view.container.querySelector('table')
    expect(table?.parentElement?.className).toBe('markdown-table-scroll')
  })
})

describe('Markdown streaming code highlighting', () => {
  const renderStreamingMarkdown = (source: string, generating = true) => (
    <MantineProvider forceColorScheme="dark">
      <BlockCodeCollapsedStateProvider>
        <Markdown generating={generating} hiddenCodeActions forceColorScheme="dark">
          {source}
        </Markdown>
      </BlockCodeCollapsedStateProvider>
    </MantineProvider>
  )

  it('defers highlighting the active code fence until streaming completes', async () => {
    const view = render(renderStreamingMarkdown('```html\n<div>one</div>'))

    expect(document.querySelector('.shiki-code-fallback')?.textContent).toContain('<div>one</div>')
    expect(highlightSync).not.toHaveBeenCalled()
    expect(highlight).not.toHaveBeenCalled()
    await waitFor(() => expect(preloadLanguage).toHaveBeenCalledWith('html'))

    view.rerender(renderStreamingMarkdown('```html\n<div>one</div>\n<p>two</p>'))
    expect(document.querySelector('.shiki-code-fallback')?.textContent).toContain('<p>two</p>')
    const streamingLines = document.querySelectorAll('.shiki-streaming-plain .line')
    expect(streamingLines).toHaveLength(3)
    expect(streamingLines[2]?.textContent).toBe('')
    expect(highlightSync).not.toHaveBeenCalled()
    expect(highlight).not.toHaveBeenCalled()

    view.rerender(renderStreamingMarkdown('```html\n<div>one</div>\n<p>two</p>\n```'))
    await waitFor(() => expect(highlightSync).toHaveBeenCalledOnce())
    expect(highlightSync).toHaveBeenCalledWith('<div>one</div>\n<p>two</p>\n', 'html', 'one-dark-pro')
    expect(document.querySelector('.shiki')?.textContent).toBe('highlighted sync')
    expect(highlight).not.toHaveBeenCalled()
  })

  const streamWithLineTokenizer = (onChunk: (chunk: string) => void = () => {}) => {
    let pending = ''
    const tokenizer = {
      pushCode: vi.fn((chunk: string) => {
        onChunk(chunk)
        const lines = (pending + chunk).split('\n')
        pending = lines.pop() ?? ''
        return lines.map((content) => [{ content, offset: 0 }])
      }),
      dispose: vi.fn(),
    }
    canStreamHighlight.mockReturnValue(true)
    createStreamHighlighter.mockReturnValue({ tokenizer })
    return tokenizer
  }

  it('highlights completed lines while streaming and highlights the whole block once it closes', async () => {
    const tokenizer = streamWithLineTokenizer()
    const lineTexts = () => Array.from(document.querySelectorAll('pre code .line'), (line) => line.textContent)

    const view = render(renderStreamingMarkdown('```js\nconst a = 1\n\nconst b'))
    const container = document.querySelector('.code-block-container')
    expect(lineTexts()).toEqual(['const a = 1', '\n', 'const b'])
    view.rerender(renderStreamingMarkdown('```js\nconst a = 1\n\nconst b = 2'))
    expect(lineTexts()).toEqual(['const a = 1', '\n', 'const b = 2'])
    expect(tokenizer.pushCode.mock.calls).toEqual([['const a = 1\n\nconst b'], [' = 2']])
    expect(highlightSync).not.toHaveBeenCalled()

    view.rerender(renderStreamingMarkdown('```js\nconst a = 1\n\nconst b = 2\n```'))
    await waitFor(() =>
      expect(highlightSync).toHaveBeenCalledWith('const a = 1\n\nconst b = 2\n', 'js', 'one-dark-pro')
    )
    expect(document.querySelector('.shiki')?.textContent).toBe('highlighted sync')
    expect(tokenizer.dispose).toHaveBeenCalledOnce()

    view.rerender(renderStreamingMarkdown('```js\nconst a = 1\n\nconst b = 2\n```', false))
    expect(document.querySelector('.code-block-container')).toBe(container)
  })

  it('applies every theme font style to streamed tokens', () => {
    canStreamHighlight.mockReturnValue(true)
    createStreamHighlighter.mockReturnValue({
      tokenizer: {
        pushCode: vi.fn(() => [[{ content: 'link', offset: 0, color: '#61afef', fontStyle: 1 | 2 | 4 | 8 }]]),
        dispose: vi.fn(),
      },
    })

    render(renderStreamingMarkdown('```md\nlink\nnext'))

    const token = document.querySelector<HTMLElement>('pre code .line span')
    expect(token?.style.fontStyle).toBe('italic')
    expect(token?.style.fontWeight).toBe('bold')
    expect(token?.style.textDecoration).toBe('underline line-through')
  })

  it('keeps a streaming block as plain text after the highlighter fails', () => {
    const tokenizer = streamWithLineTokenizer(() => {
      throw new Error('tokenizer failed')
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const view = render(renderStreamingMarkdown('```js\nconst a = 1'))
    view.rerender(renderStreamingMarkdown('```js\nconst a = 1\nconst b = 2'))

    expect(document.querySelector('.shiki-streaming-plain')?.textContent).toContain('const b = 2')
    expect(tokenizer.pushCode).toHaveBeenCalledOnce()
    expect(tokenizer.dispose).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })

  it.each([
    ['tilde fence', '~~~html\n<div>one</div>'],
    ['longer backtick fence with embedded backticks', '````html\n<div data-marker="```">one</div>'],
  ])('recognizes an unclosed %s using Markdown fence semantics', async (_name, source) => {
    render(renderStreamingMarkdown(source))

    expect(document.querySelector('.shiki-streaming-plain')?.textContent).toContain('<div')
    expect(highlightSync).not.toHaveBeenCalled()
    expect(highlight).not.toHaveBeenCalled()
    await waitFor(() => expect(preloadLanguage).toHaveBeenCalledWith('html'))
  })
})

describe('Markdown quoted streaming code fences', () => {
  const renderCode = (source: string) =>
    render(
      <MantineProvider forceColorScheme="dark">
        <BlockCodeCollapsedStateProvider>
          <Markdown generating hiddenCodeActions forceColorScheme="dark">
            {source}
          </Markdown>
        </BlockCodeCollapsedStateProvider>
      </MantineProvider>
    )

  it('highlights a closed code block inside a blockquote during generation', () => {
    renderCode('> ```html\n> <div>one</div>\n> ```')
    expect(document.querySelector('.shiki-streaming-plain')).toBeNull()
    expect(highlightSync).toHaveBeenCalled()
  })

  it.each([
    ['top-level', '```html\n<div>one</div>\n> ```'],
    ['quoted', '> ```html\n> <div>one</div>\n> > ```'],
  ])('keeps a literal quote marker inside %s code from closing the fence', (_name, source) => {
    renderCode(source)
    expect(document.querySelector('.shiki-streaming-plain')?.textContent).toContain('> ```')
    expect(highlightSync).not.toHaveBeenCalled()
  })
})

describe('Markdown code block font size', () => {
  const renderCodeBlock = (source: string, generating = false) =>
    render(
      <MantineProvider forceColorScheme="dark">
        <BlockCodeCollapsedStateProvider>
          <Markdown generating={generating} hiddenCodeActions forceColorScheme="dark">
            {source}
          </Markdown>
        </BlockCodeCollapsedStateProvider>
      </MantineProvider>
    )

  it('does not override the message font size for highlighted code', () => {
    renderCodeBlock('```ts\nconst answer = 42\n```')

    const codeWrapper = document.querySelector('.shiki-code-wrapper:not(.shiki-code-fallback)')
    expect(codeWrapper).not.toBeNull()
    expect(codeWrapper?.classList.contains('text-xs')).toBe(false)
  })

  it('does not override the message font size while code is streaming', () => {
    renderCodeBlock('```ts\nconst answer = 42', true)

    const codeWrapper = document.querySelector('.shiki-streaming-plain')?.closest('.shiki-code-wrapper')
    expect(codeWrapper).not.toBeNull()
    expect(codeWrapper?.classList.contains('text-xs')).toBe(false)
  })

  it('does not override the message font size while highlighting loads', () => {
    highlightSync.mockReturnValueOnce(null)
    highlight.mockReturnValueOnce(new Promise<string>(() => {}))
    renderCodeBlock('```ts\nconst answer = 42\n```')

    const codeWrapper = document.querySelector('.shiki-code-fallback')
    expect(codeWrapper).not.toBeNull()
    expect(codeWrapper?.querySelector('.shiki-streaming-plain')).toBeNull()
    expect(codeWrapper?.classList.contains('text-xs')).toBe(false)
  })
})

describe('Markdown images', () => {
  it('opens a rendered image in the shared viewer and preserves image metadata', async () => {
    render(<Markdown>{'![Generated preview](https://example.com/image.png?x=1&y=2 "Result")'}</Markdown>)

    const image = screen.getByRole('img', { name: 'Generated preview' })
    const viewerItem = screen.getByTestId('image-viewer-item')
    expect(image.getAttribute('title')).toBe('Result')
    expect(image.classList.contains('cursor-zoom-in')).toBe(true)
    expect(viewerItem.getAttribute('data-original')).toBe('https://example.com/image.png?x=1&y=2')
    expect(screen.getByTestId('image-viewer').getAttribute('data-download-label')).toBe('Download')

    Object.defineProperties(image, {
      naturalWidth: { configurable: true, value: 1280 },
      naturalHeight: { configurable: true, value: 720 },
    })
    fireEvent.load(image)

    await waitFor(() => {
      expect(viewerItem.getAttribute('data-width')).toBe('1280')
      expect(viewerItem.getAttribute('data-height')).toBe('720')
    })

    fireEvent.click(image)
    expect(openViewer).toHaveBeenCalledOnce()
  })

  it('opens linked images without navigating the enclosing link', () => {
    render(<Markdown>{'[![Linked preview](https://example.com/image.png)](https://example.com/destination)'}</Markdown>)

    const image = screen.getByRole('img', { name: 'Linked preview' })
    expect(fireEvent.click(image)).toBe(false)
    expect(openViewer).toHaveBeenCalledOnce()
  })

  it('groups all images from one Markdown block in one viewer', () => {
    render(
      <Markdown>{'![First](https://example.com/first.png)\n\n![Second](https://example.com/second.png)'}</Markdown>
    )

    expect(screen.getAllByTestId('image-viewer')).toHaveLength(1)
    expect(screen.getAllByTestId('image-viewer-item')).toHaveLength(2)
  })
})

describe('Markdown in-page links', () => {
  const originalScrollIntoView = Element.prototype.scrollIntoView
  let scrolledTo: Element[] = []

  beforeEach(() => {
    scrolledTo = []
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolledTo.push(this)
    }
  })

  afterEach(() => {
    Element.prototype.scrollIntoView = originalScrollIntoView
  })

  const renderTwoReplies = () =>
    render(
      <>
        <Markdown>{'First reply[^1]\n\n[^1]: first note'}</Markdown>
        <Markdown>{'Second reply[^1]\n\n[^1]: second note'}</Markdown>
      </>
    )

  it('scrolls to the footnote of the same reply instead of opening the link', () => {
    renderTwoReplies()

    const reference = screen.getAllByRole('link', { name: '1' })[1]
    expect(reference.getAttribute('href')).toBe('#user-content-fn-1')
    expect(fireEvent.click(reference)).toBe(false)
    expect(scrolledTo).toHaveLength(1)
    expect(scrolledTo[0].textContent).toContain('second note')
  })

  it('scrolls back to the footnote reference from its back-reference', () => {
    renderTwoReplies()

    const backReference = screen.getAllByRole('link', { name: 'Back to reference 1' })[1]
    expect(fireEvent.click(backReference)).toBe(false)
    expect(scrolledTo).toHaveLength(1)
    expect(scrolledTo[0].closest('p')?.textContent).toContain('Second reply')
  })

  it('does nothing for a fragment link without a target', () => {
    render(<Markdown>{'[jump](#missing-section)'}</Markdown>)

    expect(fireEvent.click(screen.getByRole('link', { name: 'jump' }))).toBe(false)
    expect(scrolledTo).toHaveLength(0)
  })
})

describe('Markdown math rendering', () => {
  it.each([
    ['\\fcolorbox{red}{white}{42}', '.fcolorbox', 'borderColor', 'red'],
    ['\\pmb{x}', '[style*="text-shadow"]', 'textShadow', '0.02em'],
  ] as const)('renders %s on engines with unstyled MathML elements', (formula, selector, property, value) => {
    render(<Markdown>{`$${formula}$`}</Markdown>)
    const visible = document.querySelector<HTMLElement>(`.katex-html ${selector}`)
    expect(visible?.style[property]).toContain(value)
    expect(document.querySelector('.katex-mathml annotation')?.textContent).toBe(formula)
    expect(document.querySelector('math [style]')).toBeNull()
  })

  it('switches fenced math between a formula and source code with the LaTeX preference', () => {
    const formula = 'x^2 + 1'
    const source = ['```math', formula, '```'].join('\n')
    const content = (enabled: boolean) => (
      <MantineProvider>
        <BlockCodeCollapsedStateProvider>
          <Markdown enableLaTeXRendering={enabled}>{source}</Markdown>
        </BlockCodeCollapsedStateProvider>
      </MantineProvider>
    )
    const { rerender } = render(content(false))
    expect(document.querySelector('.katex')).toBeNull()
    expect(highlightSync).toHaveBeenCalledWith(expect.stringContaining(formula), 'math', expect.anything())
    rerender(content(true))
    expect(document.querySelector('.katex-display annotation')?.textContent?.trim()).toBe(formula)
  })
})

describe('Markdown LaTeX equation tags', () => {
  it('renders \\tag as a display-math equation number', () => {
    render(
      <Markdown>
        {`$$
s+\\sum_{j=1}^{k}R_j\\le \\ell_k.
\\tag{1}
$$`}
      </Markdown>
    )

    const displayMath = document.querySelector('.katex-display')
    const tag = displayMath?.querySelector('.tag')
    expect(displayMath).not.toBeNull()
    expect(tag?.textContent).toContain('(1)')
  })
})

describe('Markdown array column separators', () => {
  const dialogue = [
    '$$',
    '\\begin{array}{@{}l@{}}',
    '\\textcolor{#777777}{\\textsf{\\scriptsize 名字}} \\\\',
    '\\colorbox{#252525}{\\textcolor{white}{\\small \\textsf{台词}}} \\\\',
    '\\textcolor{#B0B0B0}{\\textsf{\\tiny 19:11 已读}}',
    '\\end{array}',
    '$$',
    '',
    '$\\textcolor{#999999}{\\textsf{旁白}}$',
  ].join('\n')

  it('renders display arrays whose column spec uses empty @{}', () => {
    render(<Markdown>{dialogue}</Markdown>)
    expect(document.querySelector('.katex-error')).toBeNull()
    expect(document.querySelector('.katex-display')?.textContent).toContain('台词')
    expect(document.querySelectorAll('.katex')).toHaveLength(2)
  })

  it('renders inline arrays whose column spec uses empty @{}', () => {
    render(<Markdown>{'Line $\\begin{array}{@{}c@{}}a\\\\b\\end{array}$ end'}</Markdown>)
    expect(document.querySelector('.katex-error')).toBeNull()
    expect(document.querySelector('.katex')).not.toBeNull()
  })

  it('renders streaming display arrays whose column spec uses empty @{}', () => {
    render(<Markdown generating>{'$$\n\\begin{array}{@{}l@{}}a\\end{array}'}</Markdown>)
    expect(document.querySelector('.katex-error')).toBeNull()
    expect(document.querySelector('.katex-display annotation')?.textContent).toContain('a')
  })

  it('still reports arrays with non-empty @{...} column material as errors', () => {
    render(<Markdown>{'$$\n\\begin{array}{@{\\quad}l}a\\end{array}\n$$'}</Markdown>)
    expect(document.querySelector('.katex-error')).not.toBeNull()
  })
})

describe('Markdown \\( \\) delimiters', () => {
  it('renders multiline \\( \\) math instead of escaped plain text', () => {
    render(<Markdown>{'\\(\n\\begin{array}{l}\na \\\\\n\\frac{1}{2}\n\\end{array}\n\\)'}</Markdown>)
    expect(document.querySelector('.katex-error')).toBeNull()
    expect(document.querySelector('.katex')).not.toBeNull()
    const outsideMath = document.body.cloneNode(true) as HTMLElement
    outsideMath.querySelectorAll('.katex').forEach((node) => node.remove())
    expect(outsideMath.textContent?.trim()).toBe('')
  })

  it('renders multiline \\( \\) arrays with empty @{} column separators', () => {
    render(<Markdown>{'\\(\n\\begin{array}{@{}l@{}}\na \\\\\nb\n\\end{array}\n\\)'}</Markdown>)
    expect(document.querySelector('.katex-error')).toBeNull()
    expect(document.querySelector('.katex')).not.toBeNull()
  })

  it('renders single-line \\( \\) as inline math', () => {
    render(<Markdown>{'用\\(x^2\\)包裹'}</Markdown>)
    expect(document.querySelector('.katex')).not.toBeNull()
  })

  it('keeps \\( \\) inside fenced code literal', () => {
    render(
      <MantineProvider>
        <BlockCodeCollapsedStateProvider>
          <Markdown>{'```latex\n\\(\n\\frac{1}{2}\n\\)\n```'}</Markdown>
        </BlockCodeCollapsedStateProvider>
      </MantineProvider>
    )
    expect(document.querySelector('.katex')).toBeNull()
    const highlightedSources = (highlightSync.mock.calls as unknown as unknown[][]).map(([code]) => String(code))
    expect(highlightedSources.some((code) => code.startsWith('\\(\n\\frac{1}{2}\n\\)'))).toBe(true)
  })

  it('reports \\fcolorbox wrapping a bare \\begin{array} as a KaTeX error', () => {
    render(<Markdown>{'\\(\n\\fcolorbox{red}{white}{\\begin{array}{l}a\\end{array}}\n\\)'}</Markdown>)
    expect(document.querySelector('.katex-error')?.getAttribute('title')).toContain(
      "Can't use function '\\begin' in text mode"
    )
  })
})

describe('Markdown math containers', () => {
  // The renderer stylesheet's KaTeX rules on top of KaTeX's own stylesheet, so computed styles match the app.
  const katexStyles = readFileSync(createRequire(import.meta.url).resolve('katex/dist/katex.min.css'), 'utf8')
  const appKatexRules = postcss
    .parse(readFileSync(path.resolve(process.cwd(), 'src/renderer/static/globals.css'), 'utf8'))
    .nodes.filter((node) => node.type === 'rule' && node.selector.includes('katex'))
    .map((node) => node.toString())
    .join('\n')
  const mathStyles = document.createElement('style')
  mathStyles.textContent = `${katexStyles}\n${appKatexRules}`

  beforeAll(() => {
    document.head.appendChild(mathStyles)
  })
  afterAll(() => {
    mathStyles.remove()
  })

  const style = (selector: string) => {
    const element = document.querySelector(selector)
    expect(element).not.toBeNull()
    return getComputedStyle(element as Element)
  }
  // A framed card. jsdom cannot apply the inline `border` shorthand KaTeX emits for \fcolorbox, so the frame comes
  // from \boxed, whose border KaTeX draws through its stylesheet.
  const cardFormula = '\\[\n\\boxed{\\begin{array}{l}\\textsf{Card}\\\\ a+b\\end{array}}\n\\]'

  it('does not clip a framed display formula inside its box', () => {
    render(<Markdown>{cardFormula}</Markdown>)
    expect(document.querySelector('.katex-error')).toBeNull()
    expect(document.querySelector('.katex-display .fbox')).not.toBeNull()
    expect(['', 'visible']).toContain(style('.katex-display > .katex').overflow)
  })

  it('pads display math evenly above and below inside its scroll box', () => {
    render(<Markdown>{cardFormula}</Markdown>)
    const display = style('.katex-display')
    expect(display.overflowX).toBe('auto')
    expect(display.paddingTop).toBe(display.paddingBottom)
    expect(Number.parseFloat(display.paddingTop)).toBeGreaterThan(0)
    expect(Number.parseFloat(display.paddingLeft)).toBeGreaterThan(0)
    expect(display.paddingLeft).toBe(display.paddingRight)
  })

  it('scrolls a paragraph with oversized inline math inside the paragraph', () => {
    render(<Markdown>{'Wide card \\(\\boxed{\\rule{78ex}{1ex}}\\) inline.'}</Markdown>)
    expect(document.querySelector('.katex-error')).toBeNull()
    expect(style('p').overflowX).toBe('auto')
  })

  it('keeps short inline math in the sentence flow on its baseline', () => {
    render(<Markdown>{'Sum $x+y$ and \\(a^2\\) stay in this sentence.'}</Markdown>)
    const paragraph = document.querySelector('p')
    const inlineMath = Array.from(paragraph?.querySelectorAll('.katex') ?? [])
    expect(inlineMath).toHaveLength(2)
    expect(document.querySelectorAll('p')).toHaveLength(1)
    expect(paragraph?.textContent).toMatch(/^Sum .+ and .+ stay in this sentence\.$/)
    for (const math of inlineMath) {
      expect(math.parentElement).toBe(paragraph)
      const computed = getComputedStyle(math)
      expect(['', 'inline']).toContain(computed.display)
      expect(['', 'baseline']).toContain(computed.verticalAlign)
    }
  })

  it('keeps ordinary display math as a centered block with a full-width formula box', () => {
    render(<Markdown>{'Before\n\n$$\na^2+b^2=c^2\n$$\n\nAfter'}</Markdown>)
    const display = style('.katex-display')
    expect(display.display).toBe('block')
    expect(display.textAlign).toBe('center')
    expect(display.overflowY).toBe('hidden')
    const formula = style('.katex-display > .katex')
    expect(formula.display).toBe('inline-block')
    expect(formula.minWidth).toBe('100%')
  })

  it('leaves paragraphs without math and fenced code outside the math scroll rule', () => {
    render(
      <MantineProvider>
        <BlockCodeCollapsedStateProvider>
          <Markdown>{'Plain paragraph.\n\n```latex\n\\(x\\)\n```'}</Markdown>
        </BlockCodeCollapsedStateProvider>
      </MantineProvider>
    )
    expect(document.querySelector('.katex')).toBeNull()
    expect(['', 'visible']).toContain(style('p').overflowX)
  })

  it.each(['light', 'dark'])('applies the same theme-neutral containers in %s mode', (scheme) => {
    document.documentElement.setAttribute('data-mantine-color-scheme', scheme)
    try {
      render(<Markdown>{`${cardFormula}\n\nInline $x$ here.`}</Markdown>)
      const display = style('.katex-display')
      expect(display.paddingTop).toBe(display.paddingBottom)
      expect(['', 'transparent', 'rgba(0, 0, 0, 0)']).toContain(display.backgroundColor)
      expect(['', 'visible']).toContain(style('.katex-display > .katex').overflow)
      expect(style('p').overflowX).toBe('auto')
    } finally {
      document.documentElement.removeAttribute('data-mantine-color-scheme')
    }
  })
})

describe('Markdown streaming display math', () => {
  const annotation = () => document.querySelector('.katex-display annotation')?.textContent

  it('keeps the last rendered formula while an unclosed block is incomplete', () => {
    const { rerender } = render(<Markdown generating>{'Total:\n\n$$\nS = n \\cdot t_0'}</Markdown>)
    expect(annotation()).toBe('S = n \\cdot t_0')

    rerender(<Markdown generating>{'Total:\n\n$$\nS = n \\cdot t_0 \\left(1 - \\frac{1}{k}'}</Markdown>)
    expect(document.querySelector('.katex-error')).toBeNull()
    expect(annotation()).toBe('S = n \\cdot t_0')

    rerender(<Markdown generating>{'Total:\n\n$$\nS = n \\cdot t_0 \\left(1 - \\frac{1}{k}\\right)'}</Markdown>)
    expect(annotation()).toBe('S = n \\cdot t_0 \\left(1 - \\frac{1}{k}\\right)')
  })

  it.each([
    ['blockquote', '> ', '> '],
    ['nested blockquote', '> > ', '> > '],
    ['compact nested blockquote', '>> ', '>> '],
    ['blockquote in a list', '- > ', '  > '],
    ['list in a blockquote', '> - ', '>   '],
  ])('holds incomplete math in a %s and reports errors as soon as it closes', (_name, opening, continuation) => {
    const source = `${opening}$$\n${continuation}x = 1`
    const { rerender } = render(<Markdown generating>{source}</Markdown>)
    expect(annotation()).toBe('x = 1')

    const incomplete = `${source} + \\frac{1}{`
    rerender(<Markdown generating>{incomplete}</Markdown>)
    expect(document.querySelector('.katex-error')).toBeNull()
    expect(annotation()).toBe('x = 1')

    rerender(<Markdown generating>{`${incomplete}\n${continuation}$$`}</Markdown>)
    expect(document.querySelector('.katex-error')).not.toBeNull()
  })

  it('renders an empty formula until the unclosed block first parses', () => {
    render(<Markdown generating>{'$$\n\\frac{1}{'}</Markdown>)
    expect(document.querySelector('.katex-error')).toBeNull()
    expect(document.querySelector('.katex-display')).not.toBeNull()
  })

  it('reports invalid math once the block is closed or generation ends', () => {
    const { rerender } = render(<Markdown generating>{'$$\n\\frac{1}{\n$$'}</Markdown>)
    expect(document.querySelector('.katex-error')).not.toBeNull()

    rerender(<Markdown>{'$$\n\\frac{1}{'}</Markdown>)
    expect(document.querySelector('.katex-error')).not.toBeNull()
  })
})

describe('Markdown sandbox file links', () => {
  it('renders hallucinated sandbox links as a file chip instead of a dead anchor', () => {
    render(<Markdown sessionId="session-1">{'[**Download plot.py**](sandbox:/mnt/data/plot.py)'}</Markdown>)

    const chip = screen.getByRole('button', { name: /Download plot\.py/ })
    expect(chip.tagName).toBe('SPAN')
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('keeps ordinary links as anchors', () => {
    render(<Markdown>{'[docs](https://example.com/docs)'}</Markdown>)

    const link = screen.getByRole('link', { name: 'docs' })
    expect(link.getAttribute('href')).toBe('https://example.com/docs')
    expect(link.getAttribute('target')).toBe('_blank')
  })

  it('rescues the linked file from the session sandbox on click', async () => {
    sandboxPersistArtifact.mockResolvedValue({ success: true, artifactPath: '/durable/plot.py' })
    sandboxExportFile.mockResolvedValue({ success: true })

    render(<Markdown sessionId="session-1">{'[download](sandbox:/mnt/data/plot.py)'}</Markdown>)
    fireEvent.click(screen.getByRole('button', { name: 'download' }))

    await waitFor(() => {
      expect(sandboxPersistArtifact).toHaveBeenCalledWith({
        sandboxPath: 'plot.py',
        sessionId: 'session-1',
        displayName: 'plot.py',
      })
      expect(sandboxExportFile).toHaveBeenCalledWith({ sandboxPath: '/durable/plot.py', suggestedName: 'plot.py' })
    })
  })

  it('degrades to an unavailable state when the file cannot be rescued', async () => {
    sandboxPersistArtifact.mockResolvedValue({ success: false, error: 'File not found' })

    render(<Markdown sessionId="session-1">{'[download](sandbox:/mnt/data/gone.py)'}</Markdown>)
    fireEvent.click(screen.getByRole('button', { name: 'download' }))

    await waitFor(() => {
      expect(screen.getByText(/File no longer available/)).toBeTruthy()
    })
    expect(sandboxExportFile).not.toHaveBeenCalled()
  })

  it('surfaces export failures and keeps the chip clickable', async () => {
    sandboxPersistArtifact.mockResolvedValue({ success: true, artifactPath: '/durable/plot.py' })
    sandboxExportFile.mockResolvedValue({ success: false, error: 'Destination is not writable' })

    render(<Markdown sessionId="session-1">{'[download](sandbox:/mnt/data/plot.py)'}</Markdown>)
    fireEvent.click(screen.getByRole('button', { name: /download/ }))

    await waitFor(() => {
      expect(screen.getByText(/Destination is not writable/)).toBeTruthy()
    })
    const chip = screen.getByRole('button', { name: /download/ })
    expect(chip.getAttribute('aria-disabled')).toBe('false')
    expect(screen.queryByText(/File no longer available/)).toBeNull()
  })

  it('ignores rapid double-clicks while a rescue is in flight', async () => {
    sandboxPersistArtifact.mockResolvedValue({ success: true, artifactPath: '/durable/plot.py' })
    sandboxExportFile.mockResolvedValue({ success: true })

    render(<Markdown sessionId="session-1">{'[download](sandbox:/mnt/data/plot.py)'}</Markdown>)
    const chip = screen.getByRole('button', { name: 'download' })
    fireEvent.click(chip)
    fireEvent.click(chip)

    await waitFor(() => {
      expect(sandboxExportFile).toHaveBeenCalledTimes(1)
    })
    expect(sandboxPersistArtifact).toHaveBeenCalledTimes(1)
  })

  it('treats a cancelled save dialog as a non-error', async () => {
    sandboxPersistArtifact.mockResolvedValue({ success: true, artifactPath: '/durable/plot.py' })
    sandboxExportFile.mockResolvedValue({ success: false, error: 'Save dialog cancelled' })

    render(<Markdown sessionId="session-1">{'[download](sandbox:/mnt/data/plot.py)'}</Markdown>)
    fireEvent.click(screen.getByRole('button', { name: 'download' }))

    await waitFor(() => {
      expect(sandboxExportFile).toHaveBeenCalled()
    })
    expect(screen.queryByText(/Save dialog cancelled/)).toBeNull()
    expect(screen.queryByText(/File no longer available/)).toBeNull()
  })
})
