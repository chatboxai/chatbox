import { sanitizeUrl } from '@braintree/sanitize-url'
import {
  isKbCitationHref,
  type KbCitationSnapshot,
  lookupKbCitation,
  parseKbCitationHref,
} from '@chatbox/core/knowledge-base/citations'
import katex from 'katex'
import type { Code, Root } from 'mdast'
import type { Math as MathNode } from 'mdast-util-math'
import {
  type ComponentProps,
  type CSSProperties,
  createContext,
  type ElementType,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import ReactMarkdown from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import type { ThemedToken } from 'shiki'
import * as latex from '../packages/latex'
import { isRenderableCodeLanguage } from './Artifact'
import 'katex/dist/katex.min.css' // `rehype-katex` does not import the CSS for you
import NiceModal from '@ebay/nice-modal-react'
import { ActionIcon, Flex, Loader, Stack, Text, useComputedColorScheme } from '@mantine/core'
import {
  IconBrandCpp,
  IconBrandCSharp,
  IconBrandCss3,
  IconBrandDocker,
  IconBrandGolang,
  IconBrandJavascript,
  IconBrandKotlin,
  IconBrandPhp,
  IconBrandPowershell,
  IconBrandPython,
  IconBrandReact,
  IconBrandRust,
  IconBrandSass,
  IconBrandSwift,
  IconBrandTypescript,
  IconBrandVue,
  IconCheck,
  IconChevronRight,
  IconCode,
  IconCopy,
  IconFileTypeCsv,
  IconFileTypeHtml,
  IconFileTypeSql,
  IconFileTypeSvg,
  IconFileTypeTxt,
  IconFileTypeXml,
  IconJson,
  IconPlayerPlayFilled,
  type IconProps,
  IconTextWrap,
  IconTextWrapDisabled,
  IconWorldUpload,
} from '@tabler/icons-react'
import clsx from 'clsx'
import { SKIP, visit } from 'unist-util-visit'
import { AppTooltip as Tooltip } from '@/components/ui/tooltip'
import { useCopied } from '@/hooks/useCopied'
import { uiStore, useUIStore } from '@/stores/uiStore'
import {
  canStreamHighlight,
  createStreamHighlighter,
  highlight,
  highlightSync,
  preloadLanguage,
  type ShikiTheme,
  type StreamHighlighter,
} from '../packages/shiki'
import { ScalableIcon } from './common/ScalableIcon'
import { ImageViewer, ImageViewerItem } from './ImageViewer'
import IconDart from './icons/Dart'
import IconJava from './icons/Java'
import { MessageMermaid, SVGPreview } from './Mermaid'
import { KnowledgeBaseCitationLink } from './message-parts/KnowledgeBaseCitationLink'
import { SandboxFileLink } from './message-parts/SandboxFileLink'
import { parseSandboxLinkHref } from './message-parts/sandbox-link'
import { type StreamingTextSegment, useStreamingTextSegments, wrapStreamingSegmentsInHast } from './streaming-text-fade'
import './shiki-code.css'

const CODE_BLOCK_COLLAPSE_LINE_THRESHOLD = 7
type RehypePlugins = NonNullable<ComponentProps<typeof ReactMarkdown>['rehypePlugins']>
type RemarkPlugins = NonNullable<ComponentProps<typeof ReactMarkdown>['remarkPlugins']>
type CodeNodeData = NonNullable<Code['data']> & { hProperties?: Record<string, unknown> }

function isUnclosedFencedBlock(node: Code | MathNode, source: string, openingPattern: RegExp): boolean {
  const startOffset = node.position?.start.offset
  const endOffset = node.position?.end.offset
  if (startOffset === undefined || endOffset !== source.length) return false

  const openingLineEnd = source.indexOf('\n', startOffset)
  const openingLine = source
    .slice(startOffset, openingLineEnd === -1 ? source.length : openingLineEnd)
    .replace(/\r$/, '')
  const openingFence = openingLine.match(openingPattern)
  if (!openingFence) return false
  if (node.position?.start.line === node.position?.end.line) return true

  const fence = openingFence[1]
  const endingLineStart = source.lastIndexOf('\n', Math.max(startOffset, endOffset - 1)) + 1
  const openingLineStart = source.lastIndexOf('\n', startOffset - 1) + 1
  const quoteDepth = source.slice(openingLineStart, startOffset).match(/>/g)?.length ?? 0
  let endingLine = source.slice(endingLineStart, endOffset).replace(/\r$/, '')
  // Remove enclosing quote markers while preserving any markers inside the fenced content.
  for (let depth = 0; depth < quoteDepth; depth++) endingLine = endingLine.replace(/^[\t ]*>[\t ]?/, '')
  const closingFence = new RegExp(`^ {0,3}\\${fence[0]}{${fence.length},}[\\t ]*$`)
  return !closingFence.test(endingLine)
}

function isUnclosedFencedCode(node: Code, source: string): boolean {
  return isUnclosedFencedBlock(node, source, /^ {0,3}(`{3,}|~{3,})/)
}

function isUnclosedMathBlock(node: MathNode, source: string): boolean {
  return isUnclosedFencedBlock(node, source, /^ {0,3}(\${2,})/)
}

function canRenderDisplayMath(value: string): boolean {
  try {
    katex.renderToString(value, { displayMode: true, throwOnError: true })
    return true
  } catch {
    return false
  }
}

/** Render-time KaTeX compatibility for math nodes; the message source passed to `Markdown` is left unchanged. */
function remarkKatexCompat() {
  return (tree: Root) => {
    visit(tree, (node) => {
      if (node.type !== 'math' && node.type !== 'inlineMath') return
      const value = latex.stripEmptyArrayColumnSeparators(node.value)
      if (value === node.value) return
      node.value = value
      const hChild = node.data?.hChildren?.[0]
      if (hChild?.type === 'text') hChild.value = value
      else if (hChild?.type === 'element') hChild.children = [{ type: 'text', value }]
    })
  }
}

/**
 * While generating, the trailing `$$` block is still being written and its partial source often fails to parse.
 * Show the last source that rendered so the formula does not flip between rendered math and a one-line error.
 */
function remarkHoldGeneratingMath(options: { generating?: boolean; renderedMath: Map<number, string> }) {
  return (tree: Root, file: { value: unknown }) => {
    if (!options.generating) {
      options.renderedMath.clear()
      return
    }
    const source = typeof file.value === 'string' ? file.value : ''
    visit(tree, 'math', (node: MathNode) => {
      const start = node.position?.start.offset
      if (start === undefined || !isUnclosedMathBlock(node, source)) return
      if (canRenderDisplayMath(node.value)) {
        options.renderedMath.set(start, node.value)
        return
      }
      const held = options.renderedMath.get(start) ?? ''
      node.value = held
      const code = node.data?.hChildren?.[0]
      if (code?.type === 'element') code.children = [{ type: 'text', value: held }]
    })
  }
}

function remarkAddCodeIndex(options: { generating?: boolean } = {}) {
  return (tree: Root, file: { value: unknown }) => {
    const source = typeof file.value === 'string' ? file.value : ''
    let counter = 0
    visit(tree, 'code', (node: Code) => {
      if (!node.data) node.data = {}
      const data = node.data as CodeNodeData
      if (!data.hProperties) data.hProperties = {}
      const hProperties = data.hProperties
      hProperties['data-code-index'] = counter++
      if (options.generating && isUnclosedFencedCode(node, source)) {
        hProperties['data-code-generating'] = true
      }
    })
  }
}

const supportsMathMLStyles =
  typeof document === 'undefined' ||
  Boolean(document.createElementNS('http://www.w3.org/1998/Math/MathML', 'mpadded').style)

function rehypeStripMathMLStyles() {
  return (tree: import('hast').Root) => {
    visit(tree, 'element', (node) => {
      if (node.tagName !== 'math') return
      visit(node, 'element', (element) => {
        if (element.properties.style) element.properties.style = undefined
      })
      return SKIP
    })
  }
}

function rehypeWrapStreamingSegments(options: StreamingTextSegment[]) {
  return (tree: import('hast').Root) => {
    wrapStreamingSegmentsInHast(tree, options)
  }
}

// HTML dir=auto skips descendants with their own dir, including loose-list paragraphs.
function containerDirection(node?: import('hast').Element): 'rtl' | 'ltr' | 'auto' {
  for (const child of node?.children ?? []) {
    if (child.type === 'element' && child.tagName !== 'pre') {
      const direction = containerDirection(child)
      if (direction !== 'auto') return direction
    } else if (child.type === 'text') {
      const first = child.value.match(/[\p{L}\u200e\u200f]/u)?.[0]
      if (first) return /[\u0590-\u08ff\u200f\ufb1d-\ufdff\ufe70-\ufefc]/u.test(first) ? 'rtl' : 'ltr'
    }
  }
  return 'auto'
}

const KbCitationsContext = createContext<ReadonlyMap<string, KbCitationSnapshot> | undefined>(undefined)

function MarkdownKbCitation({ href, children }: { href?: string; children: ReactNode }) {
  const kbCitations = useContext(KbCitationsContext)
  const kbTarget = parseKbCitationHref(href)
  const snapshot = kbTarget ? lookupKbCitation(kbCitations, kbTarget) : undefined
  if (!snapshot) {
    return <span>{children}</span>
  }
  return <KnowledgeBaseCitationLink snapshot={snapshot}>{children}</KnowledgeBaseCitationLink>
}

function Markdown(props: {
  children: string
  uniqueId?: string
  sessionId?: string
  enableLaTeXRendering?: boolean
  enableMermaidRendering?: boolean
  hiddenCodeActions?: boolean
  hiddenCodeCopyButton?: boolean
  className?: string
  generating?: boolean
  forceColorScheme?: 'light' | 'dark'
  onCodeCopy?: () => void
  onPreviewWebpage?: () => void
}) {
  const {
    children,
    uniqueId,
    sessionId,
    enableLaTeXRendering = true,
    enableMermaidRendering = true,
    hiddenCodeActions,
    hiddenCodeCopyButton,
    className,
    generating,
    forceColorScheme,
    onCodeCopy,
    onPreviewWebpage,
  } = props

  const fallbackId = useId()
  const processedChildren = useMemo(
    () => (enableLaTeXRendering ? latex.processLaTeX(children) : children),
    [children, enableLaTeXRendering]
  )
  const [renderedMath] = useState(() => new Map<number, string>())
  const remarkPlugins = useMemo<RemarkPlugins>(
    () =>
      enableLaTeXRendering
        ? [
            remarkGfm,
            remarkMath,
            remarkKatexCompat,
            [remarkHoldGeneratingMath, { generating, renderedMath }],
            remarkBreaks,
            [remarkAddCodeIndex, { generating }],
          ]
        : [remarkGfm, remarkBreaks, [remarkAddCodeIndex, { generating }]],
    [enableLaTeXRendering, generating, renderedMath]
  )
  const streamingSegments = useStreamingTextSegments(processedChildren, generating, uniqueId)
  const rehypePlugins = useMemo<RehypePlugins>(() => {
    const plugins: RehypePlugins = []
    if (enableLaTeXRendering) {
      plugins.push(rehypeKatex)
      if (!supportsMathMLStyles) plugins.push(rehypeStripMathMLStyles)
    }
    if (streamingSegments.length > 0) plugins.push([rehypeWrapStreamingSegments, streamingSegments])
    return plugins
  }, [enableLaTeXRendering, streamingSegments])

  return (
    <ImageViewer>
      <ReactMarkdown
        className={`break-words [overflow-wrap:anywhere] ${className || ''}`}
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        // react-markdown's default defaultUrlTransform will incorrectly encode query parameters in URLs (e.g. & becomes &amp;)
        // Use sanitizeUrl here to avoid that and to prevent XSS attacks
        urlTransform={(url) => sanitizeUrl(url)}
        components={useMemo(
          () => ({
            // biome-ignore lint/suspicious/noExplicitAny: react-markdown code component props are loosely typed
            code: (props: any) => {
              const codeIndex = typeof props['data-code-index'] === 'number' ? props['data-code-index'] : -1
              return (
                <CodeRenderer
                  {...props}
                  uniqueId={uniqueId ? `${uniqueId}-code-${codeIndex}` : undefined}
                  wrapStateId={`${uniqueId || fallbackId}-code-${codeIndex}`}
                  sessionId={sessionId}
                  hiddenCodeActions={hiddenCodeActions}
                  hiddenCodeCopyButton={hiddenCodeCopyButton}
                  enableMermaidRendering={enableMermaidRendering}
                  // The remark plugin marks open fences only while generating, so this component keeps its identity
                  // when generation ends and finished blocks stay mounted.
                  generating={Boolean(props['data-code-generating'])}
                  forceColorScheme={forceColorScheme}
                  onCodeCopy={onCodeCopy}
                  onPreviewWebpage={onPreviewWebpage}
                />
              )
            },
            a: ({ node, href, children: linkChildren, ...props }) => {
              // Models sometimes hand-write sandbox "download links" (sandbox:/mnt/data/...)
              // instead of calling create_download. Those hrefs are dead — render a file
              // chip that rescues the file from the session sandbox instead.
              const sandboxTarget = parseSandboxLinkHref(href)
              if (sandboxTarget) {
                return (
                  <SandboxFileLink target={sandboxTarget} sessionId={sessionId}>
                    {linkChildren}
                  </SandboxFileLink>
                )
              }
              if (isKbCitationHref(href)) {
                return <MarkdownKbCitation href={href}>{linkChildren}</MarkdownKbCitation>
              }
              return (
                <a
                  {...props}
                  href={href}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(e) => {
                    e.stopPropagation()
                    if (href?.startsWith('#')) {
                      e.preventDefault()
                      scrollToNearestFragmentTarget(e.currentTarget, href.slice(1))
                    }
                  }}
                >
                  {linkChildren}
                </a>
              )
            },
            p: ({ node, ...props }) => <p {...props} dir="auto" />,
            h1: ({ node, ...props }) => <h1 {...props} dir="auto" />,
            h2: ({ node, ...props }) => <h2 {...props} dir="auto" />,
            h3: ({ node, ...props }) => <h3 {...props} dir="auto" />,
            h4: ({ node, ...props }) => <h4 {...props} dir="auto" />,
            h5: ({ node, ...props }) => <h5 {...props} dir="auto" />,
            h6: ({ node, ...props }) => <h6 {...props} dir="auto" />,
            ul: ({ node, ...props }) => <ul {...props} dir={containerDirection(node)} />,
            ol: ({ node, ...props }) => <ol {...props} dir={containerDirection(node)} />,
            li: ({ node, ...props }) => <li {...props} dir={containerDirection(node)} />,
            blockquote: ({ node, ...props }) => <blockquote {...props} dir={containerDirection(node)} />,
            img: ({ node, ...props }) => <MarkdownImage {...props} />,
            // Wide tables scroll inside their own box so the surrounding reply keeps its width.
            table: ({ node, ...props }) => (
              <div className="markdown-table-scroll">
                <table {...props} />
              </div>
            ),
          }),
          [
            uniqueId,
            fallbackId,
            sessionId,
            hiddenCodeActions,
            hiddenCodeCopyButton,
            enableMermaidRendering,
            forceColorScheme,
            onCodeCopy,
            onPreviewWebpage,
          ]
        )}
      >
        {processedChildren}
      </ReactMarkdown>
    </ImageViewer>
  )
}

const MemoizedMarkdown = memo(Markdown)

function MarkdownWithKbCitations({
  kbCitations,
  ...props
}: ComponentProps<typeof Markdown> & { kbCitations?: ReadonlyMap<string, KbCitationSnapshot> }) {
  return (
    <KbCitationsContext.Provider value={kbCitations}>
      <MemoizedMarkdown {...props} />
    </KbCitationsContext.Provider>
  )
}

export default memo(MarkdownWithKbCitations)

function scrollToNearestFragmentTarget(link: HTMLElement, fragment: string) {
  const id = decodeFragment(fragment)
  if (!id) return
  const matches = Array.from(link.ownerDocument.querySelectorAll('[id]')).filter((element) => element.id === id)
  for (let scope = link.parentElement; scope && matches.length > 0; scope = scope.parentElement) {
    const container = scope
    const target = matches.find((element) => container.contains(element))
    if (target) {
      target.scrollIntoView({ block: 'center' })
      return
    }
  }
}

function decodeFragment(fragment: string): string {
  try {
    return decodeURIComponent(fragment)
  } catch {
    return fragment
  }
}

function parseImageDimension(value: number | string | undefined): number | undefined {
  if (typeof value === 'number') return value > 0 ? value : undefined
  if (typeof value !== 'string') return undefined
  const parsed = Number.parseInt(value, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

function MarkdownImage({ src, alt, width, height, className, onLoad, onClick, ...props }: ComponentProps<'img'>) {
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number }>()

  if (!src) return <img {...props} alt={alt} width={width} height={height} className={className} />

  const viewerWidth = naturalSize?.width ?? parseImageDimension(width) ?? 1024
  const viewerHeight = naturalSize?.height ?? parseImageDimension(height) ?? 1024

  return (
    <ImageViewerItem
      original={src}
      thumbnail={src}
      width={viewerWidth}
      height={viewerHeight}
      alt={alt}
      caption={props.title}
    >
      {({ ref, open }) => (
        <img
          {...props}
          ref={ref}
          src={src}
          alt={alt}
          width={width}
          height={height}
          className={clsx(className, 'cursor-zoom-in')}
          onLoad={(event) => {
            onLoad?.(event)
            const image = event.currentTarget
            if (image.naturalWidth > 0 && image.naturalHeight > 0) {
              setNaturalSize({ width: image.naturalWidth, height: image.naturalHeight })
            }
          }}
          onClick={(event) => {
            onClick?.(event)
            if (event.defaultPrevented) return
            event.preventDefault()
            event.stopPropagation()
            open(event)
          }}
        />
      )}
    </ImageViewerItem>
  )
}

export const CodeRenderer = memo(
  (props: {
    children: string
    className?: string
    uniqueId?: string
    wrapStateId?: string
    sessionId?: string
    hiddenCodeActions?: boolean
    hiddenCodeCopyButton?: boolean
    generating?: boolean
    enableMermaidRendering?: boolean
    forceColorScheme?: 'light' | 'dark'
    onCodeCopy?: () => void
    onPreviewWebpage?: () => void
  }) => {
    const {
      children,
      className,
      hiddenCodeActions,
      hiddenCodeCopyButton,
      generating,
      enableMermaidRendering,
      forceColorScheme,
      onCodeCopy,
      onPreviewWebpage,
    } = props
    const language = /language-([\w+#]+)/.exec(className || '')?.[1] || 'text'
    if (!String(children).includes('\n')) {
      return <InlineCode className={className}>{children}</InlineCode>
    }
    if (language === 'mermaid' && enableMermaidRendering) {
      return <MessageMermaid source={String(children)} generating={generating} />
    }

    return (
      <>
        <BlockCode
          uniqueId={props.uniqueId}
          wrapStateId={props.wrapStateId}
          sessionId={props.sessionId}
          hiddenCodeActions={hiddenCodeActions}
          hiddenCodeCopyButton={hiddenCodeCopyButton}
          language={language}
          generating={generating}
          forceColorScheme={forceColorScheme}
          onCodeCopy={onCodeCopy}
          onPreviewWebpage={onPreviewWebpage}
        >
          {children}
        </BlockCode>
        {language === 'svg' ||
        (language === 'text' && String(children).startsWith('<svg')) ||
        (language === 'xml' && String(children).startsWith('<svg')) ||
        (language === 'html' && String(children).startsWith('<svg')) ? (
          <SVGPreview xmlCode={String(children)} className="max-w-sm" generating={generating} />
        ) : null}
      </>
    )
  }
)

const InlineCode = memo((props: { children: string; className?: string }) => {
  const { children, className } = props
  return (
    <code
      className={clsx(
        'inline-code bg-chatbox-background-secondary text-[0.85em] rounded-sm px-1 py-0.5 mx-0.5',
        className
      )}
    >
      {children}
    </code>
  )
})

// Define the Context type
interface BlockCodeCollapsedStateContextType {
  wrappedStates: Record<string, boolean>
  toggleWrap: (id: string) => void
  collapsedStates: Record<string, boolean>
  toggleCollapse: (id: string) => void
  setCollapse: (id: string, collapsed: boolean) => void
  isCollapsed: (id: string) => boolean
  resetAll: () => void
}

// Create the Context
const BlockCodeCollapsedStateContext = createContext<BlockCodeCollapsedStateContextType | undefined>(undefined)

// Provider Props type
interface BlockCodeCollapsedStateProviderProps {
  children: ReactNode
  defaultCollapsed?: boolean // default collapsed state
}

// Provider component
export const BlockCodeCollapsedStateProvider: React.FC<BlockCodeCollapsedStateProviderProps> = ({
  children,
  defaultCollapsed = false,
}) => {
  const [wrappedStates, setWrappedStates] = useState<Record<string, boolean>>({})
  const toggleWrap = useCallback(
    (id: string) => {
      const { codeBlockWrap, setCodeBlockWrap } = uiStore.getState()
      const wrapped = !(wrappedStates[id] ?? codeBlockWrap)
      setWrappedStates((previous) => ({ ...previous, [id]: wrapped }))
      setCodeBlockWrap(wrapped)
    },
    [wrappedStates]
  )
  const [collapsedStates, setCollapsedStates] = useState<Record<string, boolean>>({})

  // Toggle collapse state
  const toggleCollapse = useCallback(
    (id: string) => {
      setCollapsedStates((prev) => ({
        ...prev,
        [id]: typeof prev[id] === 'boolean' ? !prev[id] : !defaultCollapsed,
      }))
    },
    [defaultCollapsed]
  )

  // Set specific collapse state
  const setCollapse = useCallback((id: string, collapsed: boolean) => {
    setCollapsedStates((prev) => ({
      ...prev,
      [id]: collapsed,
    }))
  }, [])

  // Check if collapsed
  const isCollapsed = useCallback(
    (id: string) => collapsedStates[id] ?? defaultCollapsed,
    [collapsedStates, defaultCollapsed]
  )

  // Reset all states
  const resetAll = useCallback(() => {
    setCollapsedStates({})
  }, [])

  const value: BlockCodeCollapsedStateContextType = useMemo(
    () => ({
      wrappedStates,
      toggleWrap,
      collapsedStates,
      toggleCollapse,
      setCollapse,
      isCollapsed,
      resetAll,
    }),
    [wrappedStates, toggleWrap, collapsedStates, toggleCollapse, setCollapse, isCollapsed, resetAll]
  )

  return <BlockCodeCollapsedStateContext.Provider value={value}>{children}</BlockCodeCollapsedStateContext.Provider>
}

// Custom hook
export const useBlockCodeCollapsedState = (messageId: string, wrapStateId = messageId) => {
  const context = useContext(BlockCodeCollapsedStateContext)
  const codeBlockWrap = useUIStore((state) => state.codeBlockWrap)

  if (context === undefined) {
    throw new Error('useBlockCodeCollapsedState must be used within a BlockCodeCollapsedStateProvider')
  }

  if (!messageId) {
    console.warn('useBlockCodeCollapsedState: messageId is empty, collapse state may not work correctly')
  }

  return {
    wrapped: context.wrappedStates[wrapStateId] ?? codeBlockWrap,
    toggleWrap: () => context.toggleWrap(wrapStateId),
    collapsed: context.isCollapsed(messageId),
    toggleCollapsed: () => context.toggleCollapse(messageId),
    setCollapsed: (collapsed: boolean) => context.setCollapse(messageId, collapsed),
  }
}

type BlockCodeProps = {
  language: string
  children: string
  uniqueId?: string
  wrapStateId?: string
  sessionId?: string
  hiddenCodeActions?: boolean
  hiddenCodeCopyButton?: boolean
  generating?: boolean
  forceColorScheme?: 'light' | 'dark'
  onCodeCopy?: () => void
  onPreviewWebpage?: () => void
}

const CodeIcons: { [key: string]: ElementType<IconProps> } = {
  HTML: IconFileTypeHtml,
  XML: IconFileTypeXml,
  JSON: IconJson,
  CSS: IconBrandCss3,
  SASS: IconBrandSass,
  SCSS: IconBrandSass,
  CSV: IconFileTypeCsv,
  SVG: IconFileTypeSvg,
  TEXT: IconFileTypeTxt,
  JAVASCRIPT: IconBrandJavascript,
  JS: IconBrandJavascript,
  TYPESCRIPT: IconBrandTypescript,
  TS: IconBrandTypescript,
  JSX: IconBrandReact,
  TSX: IconBrandReact,
  VUE: IconBrandVue,
  JAVA: IconJava,
  SWIFT: IconBrandSwift,
  KOTLIN: IconBrandKotlin,
  PYTHON: IconBrandPython,
  PY: IconBrandPython,
  PHP: IconBrandPhp,
  GO: IconBrandGolang,
  GOLANG: IconBrandGolang,
  CPP: IconBrandCpp,
  'C++': IconBrandCpp,
  CSHARP: IconBrandCSharp,
  'C#': IconBrandCSharp,
  RUST: IconBrandRust,
  BASH: IconBrandPowershell,
  SHELL: IconBrandPowershell,
  POWERSHELL: IconBrandPowershell,
  SQL: IconFileTypeSql,
  MYSQL: IconFileTypeSql,
  DOCKER: IconBrandDocker,
  DOCKERFILE: IconBrandDocker,
  DART: IconDart,
}

function useShikiHtml(code: string, language: string, theme: ShikiTheme): string | null {
  const syncHtml = useMemo(() => highlightSync(code, language, theme), [code, language, theme])
  const [asyncHtml, setAsyncHtml] = useState<string | null>(null)

  useEffect(() => {
    if (syncHtml !== null) return
    let cancelled = false
    highlight(code, language, theme)
      .then((result) => {
        if (!cancelled && result !== null) setAsyncHtml(result)
      })
      .catch(() => {
        // highlight resolves null on failure; keep the plain fallback rendered
        // even if a rejection ever slips through.
      })
    return () => {
      cancelled = true
    }
  }, [syncHtml, code, language, theme])

  return syncHtml ?? asyncHtml
}

const HighlightedShikiCodeBlock = memo(
  ({
    code,
    language,
    theme,
    lineNumberStyle,
  }: {
    code: string
    language: string
    theme: ShikiTheme
    lineNumberStyle: CSSProperties
  }) => {
    const html = useShikiHtml(code, language, theme)

    if (!html) {
      return (
        <div className="shiki-code-wrapper shiki-code-fallback max-w-full min-w-0" style={lineNumberStyle}>
          <pre>
            <code>{code}</code>
          </pre>
        </div>
      )
    }

    return (
      <div
        className="shiki-code-wrapper max-w-full min-w-0"
        style={lineNumberStyle}
        // biome-ignore lint/security/noDangerouslySetInnerHtml: shiki generates safe HTML from code tokenization
        dangerouslySetInnerHTML={{ __html: html }}
      />
    )
  }
)

const StreamingPlainCodeBlock = memo(
  ({ lines, language, lineNumberStyle }: { lines: string[]; language: string; lineNumberStyle: CSSProperties }) => {
    useEffect(() => {
      void preloadLanguage(language)
    }, [language])

    return (
      <div className="shiki-code-wrapper shiki-code-fallback max-w-full min-w-0" style={lineNumberStyle}>
        <pre className="shiki shiki-streaming-plain">
          <code>
            {lines.map((line, lineIndex) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: streaming lines only append, so existing indexes stay stable
              <span className="line" key={lineIndex}>
                {line}
                {lineIndex < lines.length - 1 ? '\n' : null}
              </span>
            ))}
          </code>
        </pre>
      </div>
    )
  }
)

// Mirrors Shiki's getTokenStyleObject, so a line looks the same before and after the block closes.
function tokenStyle(token: ThemedToken): CSSProperties | undefined {
  const fontStyle = token.fontStyle ?? 0
  if (!token.color && !fontStyle) return undefined
  const decorations = [fontStyle & 4 ? 'underline' : '', fontStyle & 8 ? 'line-through' : ''].filter(Boolean)
  return {
    color: token.color,
    fontStyle: fontStyle & 1 ? 'italic' : undefined,
    fontWeight: fontStyle & 2 ? 'bold' : undefined,
    textDecoration: decorations.length ? decorations.join(' ') : undefined,
  }
}

const HighlightedLine = memo(({ tokens }: { tokens: ThemedToken[] }) => (
  <span className="line">
    {/* An empty block adds no line break to copied text; the newline keeps blank lines in a selection. */}
    {tokens.every((token) => token.content.length === 0)
      ? '\n'
      : tokens.map((token, tokenIndex) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a completed line's tokens never change
          <span key={tokenIndex} style={tokenStyle(token)}>
            {token.content}
          </span>
        ))}
  </span>
))

type StreamedLines = { key: string; code: string; highlighter: StreamHighlighter | null; lines: ThemedToken[][] }

const StreamingHighlightedCodeBlock = memo(
  ({
    code: blockText,
    language,
    theme,
    lineNumberStyle,
  }: {
    code: string
    language: string
    theme: ShikiTheme
    lineNumberStyle: CSSProperties
  }) => {
    const streamRef = useRef<StreamedLines | null>(null)
    useEffect(
      () => () => {
        streamRef.current?.highlighter?.tokenizer.dispose()
        streamRef.current = null
      },
      []
    )

    // Markdown ends every code block with a newline; the text after the last real one is the line still being written.
    const code = blockText.endsWith('\n') ? blockText.slice(0, -1) : blockText
    const key = `${theme}\0${language}`
    let stream = streamRef.current
    if (stream && (stream.key !== key || !code.startsWith(stream.code))) {
      stream.highlighter?.tokenizer.dispose()
      stream = null
    }
    if (!stream) {
      stream = { key, code: '', highlighter: createStreamHighlighter(language, theme), lines: [] }
      streamRef.current = stream
    }
    // Only the text after the previous render reaches the tokenizer, so each chunk costs its own new lines.
    if (stream.highlighter && code.length > stream.code.length) {
      try {
        for (const line of stream.highlighter.tokenizer.pushCode(code.slice(stream.code.length)))
          stream.lines.push(line)
        stream.code = code
      } catch (error) {
        console.warn('Failed to highlight streaming code block; showing plain text until it finishes', error)
        stream.highlighter.tokenizer.dispose()
        stream.highlighter = null
      }
    }
    if (!stream.highlighter) {
      return (
        <StreamingPlainCodeBlock lines={blockText.split('\n')} language={language} lineNumberStyle={lineNumberStyle} />
      )
    }

    return (
      <div className="shiki-code-wrapper max-w-full min-w-0" style={lineNumberStyle}>
        <pre
          className={`shiki ${theme}`}
          style={{ backgroundColor: stream.highlighter.bg, color: stream.highlighter.fg }}
          tabIndex={0}
        >
          <code className="shiki-streaming-lines">
            {stream.lines.map((tokens, lineIndex) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: streaming lines only append, so existing indexes stay stable
              <HighlightedLine key={lineIndex} tokens={tokens} />
            ))}
            <span className="line">{code.slice(code.lastIndexOf('\n') + 1)}</span>
          </code>
        </pre>
      </div>
    )
  }
)

const ShikiCodeBlock = memo(
  ({
    code,
    language,
    theme,
    generating,
  }: {
    code: string
    language: string
    theme: ShikiTheme
    generating?: boolean
  }) => {
    const lines = useMemo(() => code.split('\n'), [code])
    const lineNumberStyle = useMemo(() => {
      const lineNumberWidth = `${Math.max(1, lines.length).toString().length - 0.5}em`
      return {
        '--shiki-line-number-width': lineNumberWidth,
      } as CSSProperties
    }, [lines.length])

    if (generating) {
      return canStreamHighlight(language) ? (
        <StreamingHighlightedCodeBlock
          code={code}
          language={language}
          theme={theme}
          lineNumberStyle={lineNumberStyle}
        />
      ) : (
        <StreamingPlainCodeBlock lines={lines} language={language} lineNumberStyle={lineNumberStyle} />
      )
    }

    return <HighlightedShikiCodeBlock code={code} language={language} theme={theme} lineNumberStyle={lineNumberStyle} />
  }
)

const BlockCode = memo(
  ({
    children,
    uniqueId,
    wrapStateId,
    sessionId,
    hiddenCodeActions,
    hiddenCodeCopyButton,
    language,
    generating,
    forceColorScheme,
    onCodeCopy,
    onPreviewWebpage,
  }: BlockCodeProps) => {
    const { t } = useTranslation()
    const fallbackId = useId()
    const computedColorScheme = useComputedColorScheme()
    const colorScheme = forceColorScheme || computedColorScheme
    const shikiTheme: ShikiTheme = colorScheme !== 'light' ? 'one-dark-pro' : 'one-light'
    const languageName = useMemo(() => language.toUpperCase(), [language])
    const isRenderableCode = useMemo(() => isRenderableCodeLanguage(language), [language])
    const canDeploy = useMemo(
      () => isRenderableCode && String(children).trim().length > 0,
      [children, isRenderableCode]
    )

    const icon = useMemo(() => CodeIcons[languageName] || IconCode, [languageName])

    const { copied, copy } = useCopied(String(children))
    const onClickCopy = useCallback(
      (event: React.MouseEvent) => {
        event.stopPropagation()
        event.preventDefault()
        copy()
        onCodeCopy?.()
      },
      [copy, onCodeCopy]
    )
    const onClickArtifact = useCallback(
      (event: React.MouseEvent) => {
        event.stopPropagation()
        event.preventDefault()
        NiceModal.show('artifact-preview', {
          htmlCode: String(children),
          uniqueId,
          sessionId,
        }).catch(() => null)
      },
      [children, uniqueId, sessionId]
    )

    const onClickDeploy = useCallback(
      (event: React.MouseEvent) => {
        event.stopPropagation()
        event.preventDefault()
        if (!canDeploy) {
          return
        }
        // 应投放侧要求改触发点为分享按钮。但注意现在语义上是 mismatch 的
        onPreviewWebpage?.()
        NiceModal.show('vibedrop-publish', { html: String(children), uniqueId, sessionId }).catch(() => null)
      },
      [canDeploy, children, uniqueId, sessionId, onPreviewWebpage]
    )

    const needCollapse = useMemo(
      () => !!uniqueId && children.split('\n').length > CODE_BLOCK_COLLAPSE_LINE_THRESHOLD,
      [uniqueId, children]
    )
    const {
      collapsed,
      toggleCollapsed,
      wrapped: wrapCode,
      toggleWrap,
    } = useBlockCodeCollapsedState(uniqueId || fallbackId, wrapStateId || uniqueId || fallbackId)
    const onClickCollapse = (event: React.MouseEvent) => {
      event.stopPropagation()
      event.preventDefault()
      toggleCollapsed()
    }

    return (
      <Stack
        gap={0}
        dir="ltr"
        className="code-block-container w-full max-w-full min-w-0 bg-chatbox-background-primary rounded-md overflow-hidden"
        data-wrap-code={wrapCode}
      >
        <Flex
          justify="space-between"
          className={clsx(
            'code-block-header px-xs pl-sm pt-xs pb-0 bg-chatbox-background-primary select-none',
            !needCollapse || !collapsed ? 'sticky top-0 z-10' : ''
          )}
        >
          <Flex align="center" gap="xs">
            {generating ? (
              <Loader size={10} />
            ) : (
              <ScalableIcon size={14} icon={icon} color="var(--chatbox-tint-tertiary)" />
            )}
            <Text span c="chatbox-tertiary" fw="500" className="font-mono text-xs">
              {languageName}
            </Text>
          </Flex>

          {!hiddenCodeActions && (
            <Flex gap="xs" align="center">
              <Tooltip label={wrapCode ? t('Auto wrap') : t('Preserve line breaks')} withArrow openDelay={1000}>
                <ActionIcon
                  variant="transparent"
                  color="chatbox-tertiary"
                  size={18}
                  aria-label={t('Auto wrap')}
                  aria-pressed={wrapCode}
                  onClick={(event) => {
                    event.stopPropagation()
                    event.preventDefault()
                    toggleWrap()
                  }}
                >
                  {wrapCode ? <IconTextWrap size={14} /> : <IconTextWrapDisabled size={14} />}
                </ActionIcon>
              </Tooltip>
              {!hiddenCodeCopyButton && (
                <Tooltip label={t('copy')} withArrow openDelay={1000}>
                  <ActionIcon
                    variant="transparent"
                    color={copied ? 'chatbox-success' : 'chatbox-tertiary'}
                    size={18}
                    onClick={onClickCopy}
                  >
                    {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
                  </ActionIcon>
                </Tooltip>
              )}

              {isRenderableCode && (
                <Tooltip label={t('Preview')} withArrow openDelay={1000}>
                  <ActionIcon variant="transparent" color="chatbox-tertiary" size={18} onClick={onClickArtifact}>
                    <IconPlayerPlayFilled size={14} />
                  </ActionIcon>
                </Tooltip>
              )}

              {canDeploy && (
                <Tooltip label={t('Publish Webpage')} withArrow openDelay={1000}>
                  <ActionIcon variant="transparent" color="chatbox-tertiary" size={18} onClick={onClickDeploy}>
                    <IconWorldUpload size={14} />
                  </ActionIcon>
                </Tooltip>
              )}

              {needCollapse && (
                <Tooltip label={collapsed ? t('Expand') : t('Collapse')} withArrow openDelay={1000}>
                  <ActionIcon
                    variant="transparent"
                    color="chatbox-tertiary"
                    size={18}
                    onClick={onClickCollapse}
                    className={clsx('transition-transform ease-linear', !collapsed ? 'rotate-90' : '')}
                  >
                    <IconChevronRight size={14} />
                  </ActionIcon>
                </Tooltip>
              )}
            </Flex>
          )}
        </Flex>

        <Stack
          className={clsx(
            'max-w-full min-w-0',
            needCollapse && collapsed && generating ? 'h-[10rem] overflow-hidden justify-end' : '',
            needCollapse && collapsed && !generating ? 'h-[10rem] overflow-auto' : ''
          )}
        >
          <ShikiCodeBlock code={children} language={language} theme={shikiTheme} generating={generating} />
        </Stack>
      </Stack>
    )
  }
)
