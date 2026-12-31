import { MDocument } from '@mastra/rag'

const PARENT_TARGET_CHARS = 1600
const PARENT_HARD_CAP_CHARS = 2400
const PARENT_HEADING_FLUSH_MIN_CHARS = 200
const CHILD_SIZE_CHARS = 448
const CHILD_OVERLAP_CHARS = 64
const MIN_CHILD_CHARS = 60
const PLAIN_PARENT_OVERLAP_CHARS = 0

export interface ParentBlock {
  parentOrder: number
  sectionPath?: string
  pageStart?: number
  pageEnd?: number
  text: string
  tokenEstimate: number
  charCount: number
}

export interface ChildChunk {
  parentOrder: number
  chunkOrder: number
  sectionPath?: string
  pageStart?: number
  pageEnd?: number
  rawText: string
  tokenEstimate: number
}

export type AttachmentChunkingPipeline = 'structured' | 'plain'

export interface AttachmentChunkingResult {
  parents: ParentBlock[]
  children: ChildChunk[]
}

interface HeadingEntry {
  level: number
  title: string
}

interface StructuralSegment {
  text: string
  sectionPath?: string
  pageStart?: number
  pageEnd?: number
  isHeading?: boolean
  kind?: 'default' | 'code' | 'math' | 'table' | 'html_table' | 'list'
}

const STRUCTURED_CHUNKING_EXTENSIONS = new Set(['md', 'mdx', 'json', 'jsonl', 'ts', 'tsx', 'js', 'jsx', 'py', 'go'])
const CODE_HASH_COMMENT_EXTENSIONS = new Set([
  'py',
  'sh',
  'bash',
  'zsh',
  'rb',
  'pl',
  'yaml',
  'yml',
  'toml',
  'ini',
  'conf',
  'r',
  'makefile',
])
const CODE_NO_TABLE_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'py',
  'go',
  'sh',
  'bash',
  'zsh',
  'rb',
  'pl',
  'yaml',
  'yml',
  'toml',
  'ini',
  'conf',
  'r',
  'json',
  'jsonl',
])
const PAGE_MARKER_PATTERN = /^\s*====\s*Page\s+(\d+)\s*====\s*$/
const ATX_HEADING_PATTERN = /^(#{1,6})\s+(.+?)\s*#*$/
const MARKDOWN_TABLE_SEPARATOR_PATTERN = /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/
const MARKDOWN_TABLE_SEPARATOR_MULTILINE_PATTERN = /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/m
const MARKDOWN_HEADING_SIGNAL_PATTERN = /^#{1,6}\s+\S/m
const MARKDOWN_NON_HEADING_SIGNAL_PATTERNS = [
  /^\s*(?:```|~~~)/m,
  MARKDOWN_TABLE_SEPARATOR_MULTILINE_PATTERN,
  /^\s*(?:\$\$|\\\[)/m,
]

interface FenceState {
  char: '`' | '~'
  length: number
}

function estimateTokenCount(text: string): number {
  return Math.ceil(text.length / 4)
}

function getFileExtension(filename?: string): string | undefined {
  if (!filename) {
    return undefined
  }
  const parts = filename.toLowerCase().split('.')
  return parts.length > 1 ? parts.at(-1) : undefined
}

function allowsMarkdownHeadings(filename?: string): boolean {
  const extension = getFileExtension(filename)
  return !extension || !CODE_HASH_COMMENT_EXTENSIONS.has(extension)
}

function allowsMarkdownTables(filename?: string): boolean {
  const extension = getFileExtension(filename)
  return !extension || !CODE_NO_TABLE_EXTENSIONS.has(extension)
}

function hasMarkdownStructure(content: string, filename?: string): boolean {
  if (allowsMarkdownHeadings(filename) && MARKDOWN_HEADING_SIGNAL_PATTERN.test(content)) {
    return true
  }
  return MARKDOWN_NON_HEADING_SIGNAL_PATTERNS.some((pattern) => pattern.test(content))
}

function parsePageMarker(line: string): number | undefined {
  const match = line.match(PAGE_MARKER_PATTERN)
  if (!match) {
    return undefined
  }
  const page = Number.parseInt(match[1], 10)
  return Number.isFinite(page) && page > 0 ? page : undefined
}

function parseAtxHeading(line: string): HeadingEntry | undefined {
  const match = line.trim().match(ATX_HEADING_PATTERN)
  if (!match) {
    return undefined
  }
  const title = match[2].trim()
  if (!title) {
    return undefined
  }
  return { level: match[1].length, title }
}

function pushHeading(stack: HeadingEntry[], entry: HeadingEntry): string {
  while (stack.length > 0 && stack[stack.length - 1].level >= entry.level) {
    stack.pop()
  }
  stack.push(entry)
  return stack.map((item) => item.title).join(' > ')
}

function mergePageBounds(
  currentStart: number | undefined,
  currentEnd: number | undefined,
  nextStart: number | undefined,
  nextEnd: number | undefined
): { pageStart?: number; pageEnd?: number } {
  const starts = [currentStart, nextStart].filter((value): value is number => value !== undefined)
  const ends = [currentEnd, nextEnd].filter((value): value is number => value !== undefined)
  return {
    pageStart: starts.length > 0 ? Math.min(...starts) : undefined,
    pageEnd: ends.length > 0 ? Math.max(...ends) : undefined,
  }
}

function isListLine(line: string): boolean {
  return /^(\s*[-*+]\s+|\s*\d+[.)]\s+)/.test(line)
}

function isPipeTableLine(line: string): boolean {
  const trimmed = line.trim()
  return trimmed.includes('|') && trimmed.length > 2
}

function parseOpeningFence(line: string): FenceState | undefined {
  const match = line.match(/^\s*(`{3,}|~{3,})(.*)$/)
  if (!match) {
    return undefined
  }
  const delimiter = match[1]
  const rest = match[2]
  if (delimiter[0] === '`' && rest.includes(delimiter)) {
    return undefined
  }
  return {
    char: delimiter[0] as '`' | '~',
    length: delimiter.length,
  }
}

function isClosingFence(line: string, activeFence: FenceState): boolean {
  const trimmed = line.trim()
  if (trimmed.length < activeFence.length) {
    return false
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] !== activeFence.char) {
      return false
    }
  }
  return true
}

function splitIntoStructuralSegments(content: string, filename?: string): StructuralSegment[] {
  const normalized = content.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  const segments: StructuralSegment[] = []
  const parseHeadings = allowsMarkdownHeadings(filename)
  const parseTables = allowsMarkdownTables(filename)

  const headingStack: HeadingEntry[] = []
  let currentSectionPath: string | undefined
  let currentPage: number | undefined
  let currentLines: string[] = []
  let segmentPageStart: number | undefined
  let segmentPageEnd: number | undefined
  let currentMode: 'default' | 'list' | 'table' = 'default'
  let activeFence: FenceState | undefined
  let activeMath: '$$' | '\\[' | undefined
  let htmlTableDepth = 0

  const trackSegmentPage = () => {
    if (currentPage === undefined) {
      return
    }
    if (segmentPageStart === undefined) {
      segmentPageStart = currentPage
    }
    segmentPageEnd = currentPage
  }

  const flush = (kind: StructuralSegment['kind'] = currentMode, isHeading = false) => {
    const text = currentLines.join('\n').trim()
    if (text) {
      segments.push({
        text,
        sectionPath: currentSectionPath,
        pageStart: segmentPageStart,
        pageEnd: segmentPageEnd,
        kind,
        isHeading,
      })
    }
    currentLines = []
    segmentPageStart = undefined
    segmentPageEnd = undefined
    currentMode = 'default'
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const trimmed = line.trim()

    if (!activeFence && !activeMath && htmlTableDepth === 0) {
      const pageNumber = parsePageMarker(line)
      if (pageNumber !== undefined) {
        currentPage = pageNumber
        continue
      }
    }

    if (activeFence) {
      trackSegmentPage()
      currentLines.push(line)
      if (isClosingFence(line, activeFence)) {
        activeFence = undefined
        flush('code')
      }
      continue
    }

    if (activeMath) {
      trackSegmentPage()
      currentLines.push(line)
      if ((activeMath === '$$' && trimmed.includes('$$')) || (activeMath === '\\[' && trimmed.includes('\\]'))) {
        activeMath = undefined
        flush('math')
      }
      continue
    }

    if (htmlTableDepth > 0) {
      trackSegmentPage()
      currentLines.push(line)
      const opens = (line.match(/<table\b/gi) ?? []).length
      const closes = (line.match(/<\/table>/gi) ?? []).length
      htmlTableDepth = Math.max(0, htmlTableDepth + opens - closes)
      if (htmlTableDepth === 0) {
        flush('html_table')
      }
      continue
    }

    const fence = parseOpeningFence(line)
    if (fence) {
      if (currentLines.length > 0) {
        flush()
      }
      activeFence = fence
      trackSegmentPage()
      currentLines.push(line)
      continue
    }

    if (trimmed.startsWith('$$')) {
      if (currentLines.length > 0) {
        flush()
      }
      trackSegmentPage()
      currentLines.push(line)
      if (trimmed.indexOf('$$', 2) !== -1) {
        flush('math')
      } else {
        activeMath = '$$'
      }
      continue
    }

    if (trimmed.startsWith('\\[')) {
      if (currentLines.length > 0) {
        flush()
      }
      trackSegmentPage()
      currentLines.push(line)
      if (trimmed.includes('\\]')) {
        flush('math')
      } else {
        activeMath = '\\['
      }
      continue
    }

    if (/^\s*<table\b/i.test(line)) {
      if (currentLines.length > 0) {
        flush()
      }
      const opens = (line.match(/<table\b/gi) ?? []).length
      const closes = (line.match(/<\/table>/gi) ?? []).length
      trackSegmentPage()
      currentLines.push(line)
      htmlTableDepth = Math.max(0, opens - closes)
      if (htmlTableDepth === 0) {
        flush('html_table')
      }
      continue
    }

    if (parseHeadings) {
      const heading = parseAtxHeading(line)
      if (heading) {
        if (currentLines.length > 0) {
          flush()
        }
        currentSectionPath = pushHeading(headingStack, heading)
        trackSegmentPage()
        currentLines.push(line)
        flush('default', true)
        continue
      }
    }

    if (!trimmed) {
      if (currentLines.length > 0) {
        flush()
      }
      continue
    }

    const nextMode: 'default' | 'list' | 'table' =
      parseTables && isPipeTableLine(line) ? 'table' : isListLine(line) ? 'list' : 'default'
    if (currentLines.length > 0 && currentMode !== 'default' && nextMode !== currentMode) {
      flush()
    } else if (currentLines.length > 0 && currentMode === 'default' && nextMode === 'table') {
      flush()
    }

    trackSegmentPage()
    currentLines.push(line)
    currentMode = nextMode
  }

  if (currentLines.length > 0) {
    const tailKind = activeFence ? 'code' : activeMath ? 'math' : htmlTableDepth > 0 ? 'html_table' : currentMode
    flush(tailKind)
  }

  return segments
}

function splitOversizedMarkdownTable(segment: StructuralSegment): StructuralSegment[] {
  const lines = segment.text.split('\n')
  if (lines.length < 3 || !MARKDOWN_TABLE_SEPARATOR_PATTERN.test(lines[1])) {
    return []
  }

  const headerLines = [lines[0], lines[1]]
  const headerPrefix = `${headerLines.join('\n')}\n`
  const dataLines = lines.slice(2)
  const parts: StructuralSegment[] = []
  let currentRows: string[] = []
  let currentLength = headerPrefix.length

  for (const row of dataLines) {
    if (headerPrefix.length + row.length > PARENT_HARD_CAP_CHARS) {
      if (currentRows.length > 0) {
        parts.push({
          text: `${headerLines.join('\n')}\n${currentRows.join('\n')}`.trim(),
          sectionPath: segment.sectionPath,
          pageStart: segment.pageStart,
          pageEnd: segment.pageEnd,
          kind: 'table',
        })
        currentRows = []
        currentLength = headerPrefix.length
      }
      const maxRowChunk = Math.max(200, PARENT_HARD_CAP_CHARS - headerPrefix.length)
      for (let offset = 0; offset < row.length; offset += maxRowChunk) {
        const rowSlice = row.slice(offset, offset + maxRowChunk).trim()
        if (rowSlice) {
          parts.push({
            text: `${headerLines.join('\n')}\n${rowSlice}`.trim(),
            sectionPath: segment.sectionPath,
            pageStart: segment.pageStart,
            pageEnd: segment.pageEnd,
            kind: 'table',
          })
        }
      }
      continue
    }

    const rowLength = row.length + 1
    if (currentRows.length > 0 && currentLength + rowLength > PARENT_HARD_CAP_CHARS) {
      parts.push({
        text: `${headerLines.join('\n')}\n${currentRows.join('\n')}`.trim(),
        sectionPath: segment.sectionPath,
        pageStart: segment.pageStart,
        pageEnd: segment.pageEnd,
        kind: 'table',
      })
      currentRows = []
      currentLength = headerPrefix.length
    }
    currentRows.push(row)
    currentLength += rowLength
  }

  if (currentRows.length > 0) {
    parts.push({
      text: `${headerLines.join('\n')}\n${currentRows.join('\n')}`.trim(),
      sectionPath: segment.sectionPath,
      pageStart: segment.pageStart,
      pageEnd: segment.pageEnd,
      kind: 'table',
    })
  }

  return parts
}

async function splitOversizedSegment(segment: StructuralSegment): Promise<StructuralSegment[]> {
  if (segment.text.length <= PARENT_HARD_CAP_CHARS) {
    return [segment]
  }

  if (segment.kind === 'table') {
    const tableParts = splitOversizedMarkdownTable(segment)
    if (tableParts.length > 0) {
      return tableParts
    }
  }

  const parts = await MDocument.fromText(segment.text).chunk({
    strategy: 'recursive',
    maxSize: PARENT_HARD_CAP_CHARS,
    overlap: 0,
  })

  return parts
    .map((part) => part.text.trim())
    .filter(Boolean)
    .map((text) => ({
      text,
      sectionPath: segment.sectionPath,
      pageStart: segment.pageStart,
      pageEnd: segment.pageEnd,
      kind: segment.kind,
    }))
}

async function buildStructuredSegments(content: string, filename?: string): Promise<StructuralSegment[]> {
  const rawSegments = splitIntoStructuralSegments(content, filename)
  const expandedSegments: StructuralSegment[] = []
  for (const segment of rawSegments) {
    const parts = await splitOversizedSegment(segment)
    expandedSegments.push(...parts)
  }
  return expandedSegments
}

interface ParentWithSegments {
  parent: ParentBlock
  segments: StructuralSegment[]
}

async function buildStructuredParentsWithSegments(content: string, filename?: string): Promise<ParentWithSegments[]> {
  const expandedSegments = await buildStructuredSegments(content, filename)
  const results: ParentWithSegments[] = []
  let currentSegments: StructuralSegment[] = []
  let currentChars = 0

  const flushParent = () => {
    const text = currentSegments
      .map((segment) => segment.text)
      .join('\n\n')
      .trim()
    if (!text) {
      currentSegments = []
      currentChars = 0
      return
    }
    let pageStart: number | undefined
    let pageEnd: number | undefined
    let sectionPath: string | undefined
    for (const segment of currentSegments) {
      const merged = mergePageBounds(pageStart, pageEnd, segment.pageStart, segment.pageEnd)
      pageStart = merged.pageStart
      pageEnd = merged.pageEnd
      if (!sectionPath && segment.sectionPath) {
        sectionPath = segment.sectionPath
      }
    }
    const parent: ParentBlock = {
      parentOrder: results.length,
      sectionPath,
      pageStart,
      pageEnd,
      text,
      tokenEstimate: estimateTokenCount(text),
      charCount: text.length,
    }
    results.push({ parent, segments: currentSegments })
    currentSegments = []
    currentChars = 0
  }

  for (const segment of expandedSegments) {
    const segmentChars = segment.text.length
    const separatorChars = currentSegments.length > 0 ? 2 : 0
    const shouldFlushForSize =
      currentSegments.length > 0 && currentChars + separatorChars + segmentChars > PARENT_HARD_CAP_CHARS
    const hasNonHeadingContent = currentSegments.some((item) => !item.isHeading)
    const shouldFlushForHeading =
      Boolean(segment.isHeading) && hasNonHeadingContent && currentChars >= PARENT_HEADING_FLUSH_MIN_CHARS

    if (shouldFlushForSize || shouldFlushForHeading) {
      flushParent()
    }

    const nextSeparator = currentSegments.length > 0 ? 2 : 0
    currentSegments.push(segment)
    currentChars += nextSeparator + segmentChars

    if (currentChars >= PARENT_TARGET_CHARS && !segment.isHeading) {
      flushParent()
    }
  }

  flushParent()
  return results
}

function splitPlainContentByPage(content: string): Array<{ text: string; page?: number }> {
  const normalized = content.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  const sections: Array<{ text: string; page?: number }> = []
  let currentPage: number | undefined
  let currentLines: string[] = []

  const flush = () => {
    const text = currentLines.join('\n').trim()
    if (text) {
      sections.push({ text, page: currentPage })
    }
    currentLines = []
  }

  for (const line of lines) {
    const pageNumber = parsePageMarker(line)
    if (pageNumber !== undefined) {
      flush()
      currentPage = pageNumber
      continue
    }
    currentLines.push(line)
  }

  flush()
  return sections
}

async function buildPlainParentsWithSegments(content: string): Promise<ParentWithSegments[]> {
  const pageSections = splitPlainContentByPage(content)
  const segments: StructuralSegment[] = []

  for (const section of pageSections) {
    if (section.text.length <= PARENT_TARGET_CHARS) {
      segments.push({
        text: section.text,
        pageStart: section.page,
        pageEnd: section.page,
      })
      continue
    }
    const parts = await MDocument.fromText(section.text).chunk({
      strategy: 'recursive',
      maxSize: PARENT_TARGET_CHARS,
      overlap: PLAIN_PARENT_OVERLAP_CHARS,
    })
    for (const part of parts) {
      const text = part.text.trim()
      if (text) {
        segments.push({
          text,
          pageStart: section.page,
          pageEnd: section.page,
        })
      }
    }
  }

  const results: ParentWithSegments[] = []
  let currentSegments: StructuralSegment[] = []
  let currentChars = 0

  const flushParent = () => {
    const text = currentSegments
      .map((segment) => segment.text)
      .join('\n\n')
      .trim()
    if (!text) {
      currentSegments = []
      currentChars = 0
      return
    }
    let pageStart: number | undefined
    let pageEnd: number | undefined
    for (const segment of currentSegments) {
      const merged = mergePageBounds(pageStart, pageEnd, segment.pageStart, segment.pageEnd)
      pageStart = merged.pageStart
      pageEnd = merged.pageEnd
    }
    results.push({
      parent: {
        parentOrder: results.length,
        sectionPath: undefined,
        pageStart,
        pageEnd,
        text,
        tokenEstimate: estimateTokenCount(text),
        charCount: text.length,
      },
      segments: currentSegments,
    })
    currentSegments = []
    currentChars = 0
  }

  for (const segment of segments) {
    const separatorChars = currentSegments.length > 0 ? 2 : 0
    if (currentSegments.length > 0 && currentChars + separatorChars + segment.text.length > PARENT_TARGET_CHARS) {
      flushParent()
    }
    const nextSeparator = currentSegments.length > 0 ? 2 : 0
    currentSegments.push(segment)
    currentChars += nextSeparator + segment.text.length
    if (currentChars >= PARENT_TARGET_CHARS) {
      flushParent()
    }
  }

  flushParent()
  return results
}

function mergeShortChildPieces(
  pieces: Array<{ text: string; sectionPath?: string; pageStart?: number; pageEnd?: number }>
): Array<{ text: string; sectionPath?: string; pageStart?: number; pageEnd?: number }> {
  if (pieces.length <= 1) {
    return pieces
  }

  const merged: Array<{ text: string; sectionPath?: string; pageStart?: number; pageEnd?: number }> = []
  let pendingShort: { text: string; sectionPath?: string; pageStart?: number; pageEnd?: number } | undefined

  for (const piece of pieces) {
    if (pendingShort) {
      const bounds = mergePageBounds(pendingShort.pageStart, pendingShort.pageEnd, piece.pageStart, piece.pageEnd)
      const combined = {
        text: `${pendingShort.text}\n\n${piece.text}`,
        sectionPath: piece.sectionPath ?? pendingShort.sectionPath,
        pageStart: bounds.pageStart,
        pageEnd: bounds.pageEnd,
      }
      pendingShort = undefined
      if (combined.text.length < MIN_CHILD_CHARS) {
        pendingShort = combined
      } else {
        merged.push(combined)
      }
      continue
    }

    if (piece.text.length < MIN_CHILD_CHARS) {
      pendingShort = piece
      continue
    }

    merged.push(piece)
  }

  if (pendingShort) {
    if (merged.length > 0) {
      const last = merged[merged.length - 1]
      const bounds = mergePageBounds(last.pageStart, last.pageEnd, pendingShort.pageStart, pendingShort.pageEnd)
      merged[merged.length - 1] = {
        text: `${last.text}\n\n${pendingShort.text}`,
        sectionPath: last.sectionPath ?? pendingShort.sectionPath,
        pageStart: bounds.pageStart,
        pageEnd: bounds.pageEnd,
      }
    } else {
      merged.push(pendingShort)
    }
  }

  return merged
}

function splitParentTextIntoSectionGroups(
  parent: ParentBlock,
  filename?: string
): Array<{ sectionPath?: string; pageStart?: number; pageEnd?: number; text: string }> {
  const parseHeadings = allowsMarkdownHeadings(filename)
  const lines = parent.text.replace(/\r\n/g, '\n').split('\n')
  const headingStack: HeadingEntry[] = parent.sectionPath
    ? parent.sectionPath
        .split(' > ')
        .map((title, idx) => ({ level: idx + 1, title: title.trim() }))
        .filter((entry) => entry.title.length > 0)
    : []
  let currentSectionPath: string | undefined = parent.sectionPath
  let currentLines: string[] = []
  let activeFence: FenceState | undefined
  const groups: Array<{ sectionPath?: string; pageStart?: number; pageEnd?: number; text: string }> = []

  const flush = () => {
    const text = currentLines.join('\n').trim()
    if (text) {
      groups.push({
        sectionPath: currentSectionPath,
        pageStart: parent.pageStart,
        pageEnd: parent.pageEnd,
        text,
      })
    }
    currentLines = []
  }

  for (const line of lines) {
    if (activeFence) {
      currentLines.push(line)
      if (isClosingFence(line, activeFence)) {
        activeFence = undefined
      }
      continue
    }

    const fence = parseOpeningFence(line)
    if (fence) {
      activeFence = fence
      currentLines.push(line)
      continue
    }

    if (parseHeadings) {
      const heading = parseAtxHeading(line)
      if (heading) {
        if (
          currentLines.length === 0 &&
          groups.length === 0 &&
          headingStack.length > 0 &&
          headingStack[headingStack.length - 1].title === heading.title
        ) {
          headingStack.pop()
        }
        const nextSectionPath = pushHeading(headingStack, heading)
        if (currentLines.length > 0 && nextSectionPath !== currentSectionPath) {
          flush()
        }
        currentSectionPath = nextSectionPath
        currentLines.push(line)
        continue
      }
    }

    currentLines.push(line)
  }

  flush()
  return groups
}

export async function buildChildChunksFromParents(parents: ParentBlock[], filename?: string): Promise<ChildChunk[]> {
  const children: ChildChunk[] = []

  for (const parent of parents) {
    const rawPieces: Array<{ text: string; sectionPath?: string; pageStart?: number; pageEnd?: number }> = []
    const sectionGroups = splitParentTextIntoSectionGroups(parent, filename)

    for (const group of sectionGroups) {
      const groupText = group.text.trim()
      if (!groupText) {
        continue
      }
      if (groupText.length <= CHILD_SIZE_CHARS) {
        rawPieces.push({
          text: groupText,
          sectionPath: group.sectionPath,
          pageStart: group.pageStart,
          pageEnd: group.pageEnd,
        })
        continue
      }
      const chunks = await MDocument.fromText(groupText).chunk({
        strategy: 'recursive',
        maxSize: CHILD_SIZE_CHARS,
        overlap: CHILD_OVERLAP_CHARS,
      })
      for (const chunk of chunks) {
        const text = chunk.text.trim()
        if (text) {
          rawPieces.push({
            text,
            sectionPath: group.sectionPath,
            pageStart: group.pageStart,
            pageEnd: group.pageEnd,
          })
        }
      }
    }

    const finalPieces = mergeShortChildPieces(rawPieces)
    for (const piece of finalPieces) {
      children.push({
        parentOrder: parent.parentOrder,
        chunkOrder: children.length,
        sectionPath: piece.sectionPath ?? parent.sectionPath,
        pageStart: piece.pageStart ?? parent.pageStart,
        pageEnd: piece.pageEnd ?? parent.pageEnd,
        rawText: piece.text,
        tokenEstimate: estimateTokenCount(piece.text),
      })
    }
  }

  return children
}

export function selectAttachmentChunkingPipeline(filename?: string, content?: string): AttachmentChunkingPipeline {
  const extension = getFileExtension(filename)
  if (extension && STRUCTURED_CHUNKING_EXTENSIONS.has(extension)) {
    return 'structured'
  }
  if (content && hasMarkdownStructure(content, filename)) {
    return 'structured'
  }
  return 'plain'
}

export async function chunkStructuredDocument(content: string, filename?: string): Promise<AttachmentChunkingResult> {
  const items = await buildStructuredParentsWithSegments(content, filename)
  const parents = items.map((item) => item.parent)
  const children = await buildChildChunksFromParents(parents, filename)
  return { parents, children }
}

export async function chunkPlainDocument(content: string, filename?: string): Promise<AttachmentChunkingResult> {
  const items = await buildPlainParentsWithSegments(content)
  const parents = items.map((item) => item.parent)
  const children = await buildChildChunksFromParents(parents, filename)
  return { parents, children }
}

export async function buildAttachmentChunks(content: string, filename?: string): Promise<AttachmentChunkingResult> {
  const pipeline = selectAttachmentChunkingPipeline(filename, content)
  return pipeline === 'structured' ? chunkStructuredDocument(content, filename) : chunkPlainDocument(content, filename)
}

export function formatPageRange(pageStart?: number, pageEnd?: number): string | undefined {
  if (pageStart === undefined) {
    return undefined
  }
  if (pageEnd !== undefined && pageEnd !== pageStart) {
    return `Pages ${pageStart}-${pageEnd}`
  }
  return `Page ${pageStart}`
}

export function buildEmbeddedText(params: {
  filename: string
  sectionPath?: string
  pageRange?: string
  pageStart?: number
  pageEnd?: number
  text: string
}): string {
  const prefixParts = [params.filename]
  if (params.sectionPath) {
    prefixParts.push(params.sectionPath)
  }
  const pageRange = params.pageRange ?? formatPageRange(params.pageStart, params.pageEnd)
  if (pageRange) {
    prefixParts.push(pageRange)
  }
  return `[${prefixParts.join(' > ')}]\n${params.text}`
}
