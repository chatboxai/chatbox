// 完全参考了： https://github.com/danny-avila/LibreChat/blob/main/client/src/utils/latex.ts

import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { visit } from 'unist-util-visit'

const markdownParser = unified().use(remarkParse)

/**
 * remark-math treats text after an opening flow fence as metadata and needs a closing fence on
 * its own line. Accept complete multiline $$ expressions with attached closing delimiters at
 * unindented top-level openings, while leaving standard fences and inline math alone.
 */
function normalizeDisplayMathMatch(match: string, offset: number, source: string): string {
  if (match.startsWith('$$$')) return match

  const tex = match.slice(2, -2)
  const firstBreak = tex.indexOf('\n')
  if (firstBreak === -1 || tex.slice(tex.lastIndexOf('\n') + 1).trim() === '') return match

  // Restrict the compatibility rewrite to column-zero openings and line-ending closers.
  if (offset !== 0 && source[offset - 1] !== '\n') return match
  const end = offset + match.length
  const nextBreak = source.indexOf('\n', end)
  const suffix = source.slice(end, nextBreak === -1 ? source.length : nextBreak)
  if (!/^[ \t]*\r?$/.test(suffix)) return match

  const newline = tex[firstBreak - 1] === '\r' ? '\r\n' : '\n'
  const openingBreak = tex.slice(0, firstBreak).trim() !== '' ? newline : ''
  return `$$${openingBreak}${tex}${newline}$$`
}

function normalizeDisplayMath(content: string): string {
  // Only a candidate with a line-start opener and a content-bearing closing line needs an
  // extra Markdown parse. Use real code node positions instead of guessing fence nesting.
  if (!/^\$\$(?!\$)[^\r\n]*\r?$/m.test(content) || !/^[^$\r\n][^\r\n]*\$\$[ \t]*\r?$/m.test(content)) {
    return content
  }

  const codeRanges: { start: number; end: number }[] = []
  visit(markdownParser.parse(content), (node, _, parent) => {
    if (node.type === 'html' && parent?.type === 'paragraph' && /^<[a-zA-Z][a-zA-Z0-9]*>$/.test(node.value)) return
    if (node.type === 'code' || node.type === 'inlineCode' || node.type === 'html') {
      const start = node.position?.start.offset
      const end = node.position?.end.offset
      if (start !== undefined && end !== undefined) codeRanges.push({ start, end })
    }
  })

  // Match pairs independently between syntax nodes that must remain literal. An unmatched
  // delimiter inside a code block cannot consume a later real math opener.
  let cursor = 0
  let normalized = ''
  const normalizeSegment = (end: number) =>
    content
      .slice(cursor, end)
      .replace(/^\$\$(?:[^\\$]|\\[\s\S]|\$(?!\$))*\$\$/gm, (match, offset) =>
        normalizeDisplayMathMatch(match, cursor + offset, content)
      )
  for (const range of codeRanges) {
    normalized += normalizeSegment(range.start)
    normalized += content.slice(range.start, range.end)
    cursor = range.end
  }
  return normalized + normalizeSegment(content.length)
}

/**
 * Preprocesses LaTeX content by replacing delimiters and escaping certain characters.
 *
 * @param content The input string containing LaTeX expressions.
 * @returns The processed string with replaced delimiters and escaped characters.
 */
export function processLaTeX(content: string): string {
  // Step 1: Protect code blocks
  const codeBlocks: string[] = []
  content = content.replace(/(```[\s\S]*?```|`[^`\n]+`)/g, (_, code) => {
    codeBlocks.push(code)
    return `<<CODE_BLOCK_${codeBlocks.length - 1}>>`
  })

  // Step 2: Protect existing LaTeX expressions
  const latexExpressions: string[] = []
  content = content.replace(
    /(\$\$[\s\S]*?\$\$|\$[^$\n]*?\$|\\\[[\s\S]*?\\\]|\\\((?:(?!\\\()[^\n])*?\\\)|\\\((?:(?!\\\(|\n[ \t]*\n)[^`])*?\\\))/g,
    (match) => {
      latexExpressions.push(match)
      return `<<LATEX_${latexExpressions.length - 1}>>`
    }
  )

  // Step 3: Escape dollar signs that are likely currency indicators
  content = content.replace(/\$(?=\d)/g, '\\$')

  // Step 4: Restore LaTeX expressions
  content = content.replace(/<<LATEX_(\d+)>>/g, (_, index) => latexExpressions[parseInt(index)])

  // Step 5: Restore code blocks
  content = content.replace(/<<CODE_BLOCK_(\d+)>>/g, (_, index) => codeBlocks[parseInt(index)])

  // Step 6: Apply additional escaping functions
  content = escapeBrackets(content)
  content = normalizeDisplayMath(content)
  content = escapeMhchem(content)

  return content
}

/**
 * Converts `\[...\]` to `$$...$$` and `\(...\)` to `$...$`, leaving code spans and fenced code untouched.
 *
 * `\(...\)` content never contains another `\(`, so a stray opener cannot swallow later math. A span on one line
 * converts as before; a span that crosses lines additionally stops at backticks (code) and blank lines
 * (paragraph boundaries), so an unmatched `\(` cannot reach into later code or later paragraphs.
 */
export function escapeBrackets(text: string): string {
  const pattern =
    /(```[\S\s]*?```|`.*?`)|\\\[([\S\s]*?[^\\])\\]|\\\(((?:(?!\\\()[^\n])*?)\\\)|\\\(((?:(?!\\\(|\n[ \t]*\n)[^`])*?)\\\)/g
  return text.replace(
    pattern,
    (
      match: string,
      codeBlock: string | undefined,
      squareBracket: string | undefined,
      roundBracket: string | undefined,
      multilineRoundBracket: string | undefined
    ): string => {
      if (codeBlock != null) {
        return codeBlock
      } else if (squareBracket != null) {
        return `$$${squareBracket}$$`
      } else if (roundBracket != null) {
        return `$${roundBracket}$`
      } else if (multilineRoundBracket != null) {
        return `$${multilineRoundBracket}$`
      }
      return match
    }
  )
}

// `\begin{array}{...}` / `\begin{darray}{...}` column spec, allowing one level of nested braces (`@{}`, `p{2cm}`).
const ARRAY_COLUMN_SPEC = /\\begin\{(d?array)\}(\s*)\{((?:[^{}]|\{[^{}]*\})*)\}/g

/**
 * KaTeX rejects every `@{...}` column separator ("Unknown column alignment: @"), which turns the whole math block
 * into an error. LaTeX templates commonly use the empty form `@{}` only to remove edge padding, so drop that form
 * from `array`/`darray` column specs. A spec that still contains `@` (non-empty `@{...}` material) is returned
 * untouched so KaTeX keeps reporting it; that material is never evaluated or moved. Only apply to math source
 * at render time, never to stored message content.
 */
export function stripEmptyArrayColumnSeparators(tex: string): string {
  if (!tex.includes('@{}')) return tex
  return tex.replace(ARRAY_COLUMN_SPEC, (match, env: string, space: string, spec: string) => {
    const stripped = spec.replaceAll('@{}', '')
    if (stripped === spec || stripped.includes('@')) return match
    return `\\begin{${env}}${space}{${stripped}}`
  })
}

export function escapeMhchem(text: string) {
  return text.replaceAll('$\\ce{', '$\\\\ce{').replaceAll('$\\pu{', '$\\\\pu{')
}
