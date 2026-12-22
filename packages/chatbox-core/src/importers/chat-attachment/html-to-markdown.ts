import type { HtmlElementLike, HtmlNodeLike } from './types'

const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'BUTTON'])

export function isHtmlElement(node: HtmlNodeLike): node is HtmlElementLike {
  return node.nodeType === 1
}

export function hasHtmlClass(element: HtmlElementLike, name: string): boolean {
  const raw = element.getAttribute('class') ?? element.className ?? ''
  if (!raw) return false
  return raw.split(/\s+/).includes(name)
}

function longestBacktickRun(value: string): number {
  let max = 0
  let current = 0
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '`') {
      current++
      if (current > max) max = current
    } else {
      current = 0
    }
  }
  return max
}

function wrapInlineCode(value: string): string {
  const fence = '`'.repeat(longestBacktickRun(value) + 1)
  const needsPadding = value.startsWith('`') || value.endsWith('`') || value.startsWith(' ') || value.endsWith(' ')
  return needsPadding ? `${fence} ${value} ${fence}` : `${fence}${value}${fence}`
}

function extractCodeLanguage(preElement: HtmlElementLike): string {
  const code = preElement.querySelector('code')
  const targets = [code, preElement]
  for (const target of targets) {
    if (!target) continue
    const cls = target.getAttribute('class') ?? target.className ?? ''
    const match = /\blanguage-([a-zA-Z0-9_+#.-]+)/.exec(cls)
    if (match?.[1]) return match[1]
  }
  return ''
}

function extractCodeText(preElement: HtmlElementLike): string {
  const codeElement = preElement.querySelector('code')
  const target = codeElement ?? preElement
  const raw = (target.textContent ?? '').replace(/\r\n/g, '\n')
  if (raw.includes('\n')) return raw.replace(/\n$/, '')
  const lines = target.querySelectorAll('.line')
  if (lines.length > 1) {
    const joined: string[] = []
    for (let i = 0; i < lines.length; i++) {
      joined.push(lines[i].textContent ?? '')
    }
    return joined.join('\n').replace(/\n$/, '')
  }
  return raw.replace(/\n$/, '')
}

function renderCodeBlock(preElement: HtmlElementLike, headerLanguage = ''): string {
  const rawCode = extractCodeText(preElement)
  const detectedLang = extractCodeLanguage(preElement) || headerLanguage.trim().toLowerCase()
  const lang = detectedLang === 'text' || detectedLang === 'plaintext' ? '' : detectedLang
  const fence = '`'.repeat(Math.max(3, longestBacktickRun(rawCode) + 1))
  return `\n\n${fence}${lang}\n${rawCode}\n${fence}\n\n`
}

function extractKatexTex(element: HtmlElementLike): string | null {
  const annotation = element.querySelector('annotation')
  if (!annotation) return null
  const encoding = annotation.getAttribute('encoding')
  if (encoding && encoding !== 'application/x-tex') return null
  const tex = (annotation.textContent ?? '').trim()
  return tex || null
}

function renderChildren(node: HtmlNodeLike, listDepth: number): string {
  let result = ''
  for (let i = 0; i < node.childNodes.length; i++) {
    result += renderNode(node.childNodes[i], listDepth)
  }
  return result
}

function renderList(element: HtmlElementLike, ordered: boolean, listDepth: number): string {
  const lines: string[] = []
  let index = 1
  const indent = '  '.repeat(listDepth)
  for (let i = 0; i < element.childNodes.length; i++) {
    const child = element.childNodes[i]
    if (!isHtmlElement(child) || child.tagName.toUpperCase() !== 'LI') continue
    const marker = ordered ? `${index++}. ` : '- '
    const body = renderChildren(child, listDepth + 1).trim()
    if (!body) continue
    const itemLines = body.split('\n')
    lines.push(`${indent}${marker}${itemLines[0]}`)
    for (let j = 1; j < itemLines.length; j++) {
      lines.push(itemLines[j] ? `${indent}  ${itemLines[j]}` : '')
    }
  }
  if (lines.length === 0) return ''
  return listDepth === 0 ? `\n\n${lines.join('\n')}\n\n` : `\n${lines.join('\n')}`
}

function renderTable(element: HtmlElementLike): string {
  const rows: string[][] = []
  const rowElements = element.querySelectorAll('tr')
  for (let i = 0; i < rowElements.length; i++) {
    const row = rowElements[i]
    const cells: string[] = []
    for (let j = 0; j < row.childNodes.length; j++) {
      const cell = row.childNodes[j]
      if (!isHtmlElement(cell)) continue
      const tag = cell.tagName.toUpperCase()
      if (tag !== 'TH' && tag !== 'TD') continue
      const text = renderChildren(cell, 0)
        .trim()
        .replace(/\s*\n+\s*/g, ' ')
        .replaceAll('|', '\\|')
      cells.push(text)
    }
    if (cells.length > 0) rows.push(cells)
  }
  if (rows.length === 0) return ''
  const colCount = Math.max(...rows.map((r) => r.length))
  const pad = (cells: string[]) => {
    const out = cells.slice()
    while (out.length < colCount) out.push('')
    return `| ${out.join(' | ')} |`
  }
  const separator = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`
  const lines = [pad(rows[0]), separator, ...rows.slice(1).map(pad)]
  return `\n\n${lines.join('\n')}\n\n`
}

function renderNode(node: HtmlNodeLike, listDepth: number): string {
  if (node.nodeType === 3) {
    const text = node.textContent ?? ''
    if (!text) return ''
    return text.replace(/[ \t\r\n]+/g, ' ')
  }
  if (!isHtmlElement(node)) return ''

  const tag = node.tagName.toUpperCase()
  if (SKIP_TAGS.has(tag)) return ''

  if (hasHtmlClass(node, 'katex-display')) {
    const tex = extractKatexTex(node)
    if (tex) return `\n\n$$\n${tex}\n$$\n\n`
  }
  if (hasHtmlClass(node, 'katex')) {
    const tex = extractKatexTex(node)
    if (tex) return `$${tex}$`
  }

  if (tag === 'BR') return '\n'
  if (tag === 'HR') return '\n\n---\n\n'
  if (tag === 'IMG') {
    const src = node.getAttribute('src') ?? ''
    if (!src || src.startsWith('data:')) return ''
    const alt = (node.getAttribute('alt') ?? '').replaceAll(']', '\\]')
    return `![${alt}](${src})`
  }

  if (hasHtmlClass(node, 'code-block-container')) {
    const pre = node.querySelector('pre')
    if (pre) {
      const header = node.querySelector('.code-block-header')
      const headerLang = (header?.textContent ?? '').trim()
      return renderCodeBlock(pre, headerLang)
    }
  }
  if (hasHtmlClass(node, 'code-block-header')) return ''

  if (tag === 'PRE') {
    return renderCodeBlock(node)
  }

  if (tag === 'CODE') {
    const raw = (node.textContent ?? '').replace(/\r\n/g, '\n')
    if (!raw) return ''
    return wrapInlineCode(raw)
  }

  const headingMatch = /^H([1-6])$/.exec(tag)
  if (headingMatch) {
    const level = Number(headingMatch[1])
    const text = renderChildren(node, listDepth).trim()
    return text ? `\n\n${'#'.repeat(level)} ${text}\n\n` : ''
  }

  if (tag === 'STRONG' || tag === 'B') {
    const inner = renderChildren(node, listDepth).trim()
    return inner ? `**${inner}**` : ''
  }

  if (tag === 'EM' || tag === 'I') {
    const inner = renderChildren(node, listDepth).trim()
    return inner ? `*${inner}*` : ''
  }

  if (tag === 'DEL' || tag === 'S') {
    const inner = renderChildren(node, listDepth).trim()
    return inner ? `~~${inner}~~` : ''
  }

  if (tag === 'A') {
    const href = (node.getAttribute('href') ?? '').trim()
    const label = renderChildren(node, listDepth).trim()
    if (!href) return label
    if (!label || label === href) return href
    return `[${label}](${href})`
  }

  if (tag === 'UL') return renderList(node, false, listDepth)
  if (tag === 'OL') return renderList(node, true, listDepth)
  if (tag === 'TABLE') return renderTable(node)

  if (tag === 'BLOCKQUOTE') {
    const inner = renderChildren(node, listDepth).trim()
    if (!inner) return ''
    const quoted = inner
      .split('\n')
      .map((line) => (line ? `> ${line}` : '>'))
      .join('\n')
    return `\n\n${quoted}\n\n`
  }

  if (tag === 'P') {
    const inner = renderChildren(node, listDepth).trim()
    return inner ? `\n\n${inner}\n\n` : ''
  }

  if (tag === 'DIV' || tag === 'SECTION' || tag === 'ARTICLE' || tag === 'MAIN') {
    const inner = renderChildren(node, listDepth)
    if (!inner.trim()) return ''
    return `\n\n${inner.trim()}\n\n`
  }

  return renderChildren(node, listDepth)
}

export function htmlNodeToMarkdown(root: HtmlNodeLike): string {
  const raw = renderNode(root, 0)
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
