import katex from 'katex'
import { describe, expect, it } from 'vitest'
import { processLaTeX, stripEmptyArrayColumnSeparators } from './latex'

describe('processLaTeX', () => {
  const complexFormula = '\\hat{f}(\\xi) = \\int_{-\\infty}^{\\infty} f(x)\\, e^{-2\\pi ix\\xi} \\,dx'
  const simpleExpression = '1 + 2 = 3'

  describe('inline LaTeX with $ delimiters', () => {
    it('should process complex formula', () => {
      const input = `$${complexFormula}$`
      const result = processLaTeX(input)
      expect(result).toBe(input)
    })

    it('should process expression starting with number', () => {
      const input = `$${simpleExpression}$`
      const result = processLaTeX(input)
      expect(result).toBe(input)
    })
  })

  describe('inline LaTeX with \\( \\) delimiters', () => {
    it('should convert complex formula to $ delimiters', () => {
      const input = `\\(${complexFormula}\\)`
      const expected = `$${complexFormula}$`
      const result = processLaTeX(input)
      expect(result).toBe(expected)
    })

    it('should convert expression starting with number to $ delimiters', () => {
      const input = `\\(${simpleExpression}\\)`
      const expected = `$${simpleExpression}$`
      const result = processLaTeX(input)
      expect(result).toBe(expected)
    })
  })

  describe('block LaTeX with $$ delimiters', () => {
    it('should process complex formula', () => {
      const input = `
$$
${complexFormula}
$$
`
      const result = processLaTeX(input)
      expect(result).toBe(input)
    })

    it('should process expression starting with number', () => {
      const input = `
$$
${simpleExpression}
$$
      `
      const result = processLaTeX(input)
      expect(result).toBe(input)
    })
  })

  describe('block LaTeX with \\[ \\] delimiters', () => {
    it('should convert complex formula to $$ delimiters', () => {
      const input = `
\\[
${complexFormula}
\\]
`
      const expected = `
$$
${complexFormula}
$$
`
      const result = processLaTeX(input)
      expect(result).toBe(expected)
    })

    it('should convert expression starting with number to $$ delimiters', () => {
      const input = `
\\[
${simpleExpression}
\\]
      `
      const expected = `
$$
${simpleExpression}
$$
      `
      const result = processLaTeX(input)
      expect(result).toBe(expected)
    })
  })
})

describe('processLaTeX multiline and boundary handling', () => {
  const multilineArray = '\\(\n\\begin{array}{l}\na \\\\\n\\frac{1}{2}\n\\end{array}\n\\)'

  it('converts multiline \\( \\) to inline $ math', () => {
    expect(processLaTeX(multilineArray)).toBe('$\n\\begin{array}{l}\na \\\\\n\\frac{1}{2}\n\\end{array}\n$')
  })

  it('converts multiline \\( \\) inside surrounding text', () => {
    expect(processLaTeX('Before \\(x +\ny\\) after')).toBe('Before $x +\ny$ after')
  })

  it('keeps converting single-line \\( \\), including user-instruction style text', () => {
    expect(processLaTeX('Wrap with \\(...\\) please')).toBe('Wrap with $...$ please')
    expect(processLaTeX('用\\(...\\)包裹')).toBe('用$...$包裹')
  })

  it('leaves \\( \\) inside fenced code untouched', () => {
    const input = '```latex\n\\(\n\\frac{1}{2}\n\\)\n```'
    expect(processLaTeX(input)).toBe(input)
  })

  it('leaves \\( \\) inside inline code untouched', () => {
    const input = 'Use `\\(x\\)` for inline math'
    expect(processLaTeX(input)).toBe(input)
  })

  it('does not let an open \\( reach into a later code fence', () => {
    const input = 'Stray \\( here\n```\n\\)\n```'
    expect(processLaTeX(input)).toBe(input)
  })

  it('does not let a stray \\( consume later inline math', () => {
    expect(processLaTeX('A stray \\( then\n\\(x\\) done')).toBe('A stray \\( then\n$x$ done')
    expect(processLaTeX('A stray \\( then \\(x\\) done')).toBe('A stray \\( then $x$ done')
  })

  it('does not let a stray \\( span a blank line into a later paragraph', () => {
    const input = 'Stray \\( here\n\nLater paragraph \\)'
    expect(processLaTeX(input)).toBe(input)
  })

  it('keeps multiline \\[ \\] and $ / $$ unchanged in behavior', () => {
    expect(processLaTeX('\\[\na\n\\]')).toBe('$$\na\n$$')
    expect(processLaTeX('$$\na\n$$')).toBe('$$\na\n$$')
    expect(processLaTeX('$a$')).toBe('$a$')
  })

  it('passes \\fcolorbox content through without rewriting it', () => {
    const renders = (tex: string) => () => katex.renderToString(tex, { displayMode: true, throwOnError: true })
    const bareArray = '\\fcolorbox{red}{white}{\\begin{array}{l}a\\end{array}}'
    const mathModeArray = '\\fcolorbox{red}{white}{$\\begin{array}{l}a\\end{array}$}'
    expect(processLaTeX(`\\(\n${bareArray}\n\\)`)).toBe(`$\n${bareArray}\n$`)
    expect(processLaTeX(`\\[\n${mathModeArray}\n\\]`)).toBe(`$$\n${mathModeArray}\n$$`)
    expect(renders(bareArray)).toThrow("Can't use function '\\begin' in text mode")
    expect(renders(mathModeArray)).not.toThrow()
    expect(renders('\\fcolorbox{red}{white}{text}')).not.toThrow()
  })

  it('protects multiline \\( \\) content from currency escaping', () => {
    expect(processLaTeX('\\(\n\\text{cost} $5\n\\)')).toBe('$\n\\text{cost} $5\n$')
  })
})

describe('stripEmptyArrayColumnSeparators', () => {
  const renders = (tex: string) => () => katex.renderToString(tex, { displayMode: true, throwOnError: true })

  it.each([
    ['\\begin{array}{@{}l@{}}a\\end{array}', '\\begin{array}{l}a\\end{array}'],
    ['\\begin{array}{@{}l}a\\end{array}', '\\begin{array}{l}a\\end{array}'],
    ['\\begin{array}{l@{}}a\\end{array}', '\\begin{array}{l}a\\end{array}'],
    ['\\begin{array}{@{}l|r@{}}a&b\\end{array}', '\\begin{array}{l|r}a&b\\end{array}'],
    ['\\begin{darray}{@{}c@{}}a\\end{darray}', '\\begin{darray}{c}a\\end{darray}'],
    ['\\begin{array} {@{}l@{}}a\\end{array}', '\\begin{array} {l}a\\end{array}'],
  ])('drops empty @{} from the column spec of %s', (input, expected) => {
    expect(renders(input)).toThrow('Unknown column alignment: @')
    expect(stripEmptyArrayColumnSeparators(input)).toBe(expected)
    expect(renders(stripEmptyArrayColumnSeparators(input))).not.toThrow()
  })

  it('renders a multi-row colorbox dialogue array with empty @{} column separators', () => {
    const input = [
      '\\begin{array}{@{}l@{}}',
      '\\textcolor{#777777}{\\textsf{\\scriptsize 名字}} \\\\',
      '\\colorbox{#252525}{\\textcolor{white}{\\small \\textsf{台词一}}} \\\\',
      '\\textcolor{#B0B0B0}{\\textsf{\\tiny 19:11 已读}} \\\\',
      '\\colorbox{#252525}{\\textcolor{white}{\\small \\textsf{台词二}}}',
      '\\end{array}',
    ].join('\n')
    expect(renders(input)).toThrow('Unknown column alignment: @')
    expect(renders(stripEmptyArrayColumnSeparators(input))).not.toThrow()
  })

  it.each([
    '\\begin{array}{l}a\\end{array}',
    '\\begin{array}{c}a\\end{array}',
    '\\begin{array}{r}a\\end{array}',
    '\\begin{array}{|l|c|r|}a&b&c\\end{array}',
    '\\frac{a}{b} + \\sqrt{x^2}',
    '\\textcolor{#777777}{\\textsf{名字}}',
    '\\colorbox{#252525}{\\textcolor{white}{台词}}',
    '\\text{email@{}example} \\begin{matrix}a\\end{matrix}',
  ])('leaves %s unchanged', (input) => {
    expect(stripEmptyArrayColumnSeparators(input)).toBe(input)
  })

  it.each([
    '\\begin{array}{@{\\quad}l}a\\end{array}',
    '\\begin{array}{@{}l@{\\hspace{1em}}r@{}}a&b\\end{array}',
    '\\begin{array}{@{<img src=x onerror=alert(1)>}l}a\\end{array}',
  ])('leaves a column spec with non-empty @{...} untouched so KaTeX still rejects it: %s', (input) => {
    expect(stripEmptyArrayColumnSeparators(input)).toBe(input)
    expect(renders(input)).toThrow('Unknown column alignment: @')
    const fallback = katex.renderToString(input, { displayMode: true, throwOnError: false })
    expect(fallback).toContain('katex-error')
    expect(fallback).not.toContain('<img')
  })

  it('returns a new string and leaves the caller string intact', () => {
    const source = '\\begin{array}{@{}l@{}}a\\end{array}'
    const original = source.slice()
    const result = stripEmptyArrayColumnSeparators(source)
    expect(source).toBe(original)
    expect(result).not.toBe(source)
  })
})
