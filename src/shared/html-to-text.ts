const BLOCK_TAGS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'DD',
  'DIV',
  'DL',
  'DT',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'HEADER',
  'HR',
  'LI',
  'MAIN',
  'NAV',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'TABLE',
  'TR',
  'UL',
])

export interface HtmlNode {
  nodeType: number
  nodeName: string
  textContent: string | null
  childNodes: ArrayLike<HtmlNode>
}

export function htmlNodeToText(root: HtmlNode): string {
  const out: string[] = []

  const walk = (node: HtmlNode) => {
    if (node.nodeType === 3) {
      out.push((node.textContent ?? '').replace(/\s+/g, ' '))
      return
    }
    if (node.nodeType !== 1) return
    const tag = node.nodeName.toUpperCase()
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return
    if (tag === 'BR') {
      out.push('\n')
      return
    }
    const heading = /^H([1-6])$/.exec(tag)
    if (heading) {
      out.push(`\n\n${'#'.repeat(Number(heading[1]))} ${(node.textContent ?? '').trim()}\n\n`)
      return
    }
    if (tag === 'PRE') {
      out.push(`\n\n${node.textContent ?? ''}\n\n`)
      return
    }
    const isBlock = BLOCK_TAGS.has(tag)
    if (isBlock) out.push(tag === 'LI' ? '\n- ' : '\n\n')
    for (const child of Array.from(node.childNodes)) walk(child)
    if (isBlock && tag !== 'LI') out.push('\n')
  }

  walk(root)
  return out
    .join('')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
