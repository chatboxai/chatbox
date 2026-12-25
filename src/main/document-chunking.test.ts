import { describe, expect, test } from 'vitest'
import {
  buildAttachmentChunks,
  buildChildChunksFromParents,
  buildEmbeddedText,
  formatPageRange,
  selectAttachmentChunkingPipeline,
} from './document-chunking'

describe('document-chunking', () => {
  test('builds nested heading section paths and ignores ordered lists', async () => {
    const markdown = [
      '# 员工手册',
      '',
      '欢迎加入星河科技。',
      '',
      '## 差旅与报销',
      '',
      '### 住宿标准',
      '',
      '1. 打开报销系统',
      '2. 上传住宿发票',
      '3. 提交部门主管审批',
      '',
      '一线城市每晚报销上限为 600 元。'.repeat(12),
      '',
      '### 交通补贴',
      '',
      '高铁二等座实报实销，打车需提供行程单。'.repeat(12),
    ].join('\n')

    const { parents, children } = await buildAttachmentChunks(markdown, 'handbook.md')
    expect(parents.length).toBeGreaterThanOrEqual(2)

    const lodgingChild = children.find((child) => child.rawText.includes('600 元'))
    expect(lodgingChild?.sectionPath).toBe('员工手册 > 差旅与报销 > 住宿标准')

    const transportChild = children.find((child) => child.rawText.includes('高铁二等座'))
    expect(transportChild?.sectionPath).toBe('员工手册 > 差旅与报销 > 交通补贴')

    for (const child of children) {
      expect(child.sectionPath).not.toContain('打开报销系统')
      expect(child.sectionPath).not.toContain('上传住宿发票')
    }
  })

  test('detects markdown structure in PDF files parsed by MinerU or Chatbox AI and extracts page markers', async () => {
    const parsedPdf = [
      '==== Page 1 ====',
      '# Product Spec',
      '',
      'Overview text for page one. '.repeat(25),
      '',
      '==== Page 2 ====',
      '## Architecture',
      '',
      'Detailed architecture description on page two. '.repeat(25),
    ].join('\n')

    expect(selectAttachmentChunkingPipeline('spec.pdf', parsedPdf)).toBe('structured')

    const { parents, children } = await buildAttachmentChunks(parsedPdf, 'spec.pdf')
    expect(parents.length).toBeGreaterThanOrEqual(2)
    expect(parents.every((parent) => !parent.text.includes('==== Page'))).toBe(true)

    const archParent = parents.find((parent) => parent.text.includes('Detailed architecture description'))
    expect(archParent?.sectionPath).toBe('Product Spec > Architecture')
    expect(archParent?.pageStart).toBe(2)
    expect(archParent?.pageEnd).toBe(2)

    const archChild = children.find((child) => child.rawText.includes('Detailed architecture description'))
    expect(archChild?.pageStart).toBe(2)
    expect(archChild?.sectionPath).toBe('Product Spec > Architecture')
  })

  test('extracts page bounds for plain PDF text without markdown headings', async () => {
    const plainPdf = [
      '==== Page 1 ====',
      'First page plain text content. '.repeat(60),
      '==== Page 2 ====',
      'Second page plain text content. '.repeat(60),
    ].join('\n')

    expect(selectAttachmentChunkingPipeline('report.pdf', plainPdf)).toBe('plain')
    const { parents } = await buildAttachmentChunks(plainPdf, 'report.pdf')
    expect(parents.length).toBeGreaterThanOrEqual(2)
    expect(parents[0].pageStart).toBe(1)
    expect(parents[parents.length - 1].pageEnd).toBe(2)
    expect(parents.every((parent) => !parent.text.includes('==== Page'))).toBe(true)
  })

  test('keeps code blocks, display math formulas, and HTML tables intact when under cap', async () => {
    const doc = [
      '# Formulas and Code',
      '',
      '$$',
      '\\text{Attention}(Q, K, V) = \\text{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V',
      '$$',
      '',
      '```ts',
      '# not a markdown heading',
      'export function score(x: number) {',
      '  return x * 2',
      '}',
      '```',
      '',
      '<table><tr><th>Key</th><th>Value</th></tr><tr><td>A</td><td>1</td></tr></table>',
    ].join('\n')

    const { parents } = await buildAttachmentChunks(doc, 'math.md')
    const combined = parents.map((parent) => parent.text).join('\n\n')
    expect(combined).toContain('\\text{Attention}(Q, K, V)')
    expect(parents.some((parent) => parent.text.includes('$$') && parent.text.includes('softmax'))).toBe(true)
    expect(parents.some((parent) => parent.text.includes('<table>') && parent.text.includes('</table>'))).toBe(true)
    expect(parents.every((parent) => !parent.sectionPath?.includes('not a markdown heading'))).toBe(true)
  })

  test('repeats markdown table header when an oversized table must be split across parents', async () => {
    const rows = Array.from({ length: 80 }, (_, index) => `| Item ${index + 1} | ${'detail '.repeat(6)} |`)
    const doc = ['# Inventory', '', '| Name | Description |', '| --- | --- |', ...rows].join('\n')

    const { parents } = await buildAttachmentChunks(doc, 'inventory.md')
    const tableParents = parents.filter((parent) => parent.text.includes('Item '))
    expect(tableParents.length).toBeGreaterThan(1)
    for (const parent of tableParents) {
      expect(parent.text).toContain('| Name | Description |')
      expect(parent.text).toContain('| --- | --- |')
    }
  })

  test('merges short orphan heading children into the following child chunk', async () => {
    const doc = [
      '# Title',
      '',
      '## Short Heading',
      '',
      'This paragraph provides substantive explanation right after the heading so they stay together.',
    ].join('\n')

    const { children } = await buildAttachmentChunks(doc, 'short.md')
    expect(children).toHaveLength(1)
    expect(children[0].rawText).toContain('## Short Heading')
    expect(children[0].rawText).toContain('substantive explanation')
  })

  test('does not treat python hash comments as markdown section headings', async () => {
    const py = ['# file comment', 'def add(a, b):', '    return a + b'].join('\n')
    const { parents } = await buildAttachmentChunks(py, 'math.py')
    expect(parents[0].sectionPath).toBeUndefined()
  })

  test('rebuilds child chunks from stored parent blocks and formats embedded text with pages', async () => {
    const children = await buildChildChunksFromParents([
      {
        parentOrder: 0,
        sectionPath: 'Chapter 1 > Setup',
        pageStart: 3,
        pageEnd: 4,
        text: 'Stored parent block text. '.repeat(30),
        tokenEstimate: 200,
        charCount: 780,
      },
    ])
    expect(children.length).toBeGreaterThanOrEqual(2)
    expect(children[0].parentOrder).toBe(0)
    expect(children[0].pageStart).toBe(3)
    expect(children[0].pageEnd).toBe(4)

    expect(formatPageRange(3, 3)).toBe('Page 3')
    expect(formatPageRange(3, 4)).toBe('Pages 3-4')
    expect(
      buildEmbeddedText({
        filename: 'guide.pdf',
        sectionPath: 'Chapter 1 > Setup',
        pageStart: 3,
        pageEnd: 4,
        text: 'hello',
      })
    ).toBe('[guide.pdf > Chapter 1 > Setup > Pages 3-4]\nhello')
  })

  test('produces identical child chunks from buildAttachmentChunks and buildChildChunksFromParents on multi-heading parents', async () => {
    const doc = [
      '# Title',
      '',
      'Brief intro paragraph that stays under two hundred characters so the subsection joins the same parent.',
      '',
      '## Sub1',
      '',
      'Detailed subsection body explaining policy and implementation steps. '.repeat(6),
      '',
      '### Deep',
      '',
      'Nested subsection content with enough text to verify heading path preservation across resume. '.repeat(5),
    ].join('\n')

    const initial = await buildAttachmentChunks(doc, 'guide.md')
    const rebuilt = await buildChildChunksFromParents(initial.parents, 'guide.md')

    expect(rebuilt).toEqual(initial.children)
    expect(rebuilt.some((child) => child.sectionPath === 'Title > Sub1')).toBe(true)
  })

  test('handles pure-table markdown, inline table prose, nested backtick fences, and inline display math safely', async () => {
    const tableOnly = [
      '| Name | Value |',
      '| --- | --- |',
      ...Array.from({ length: 120 }, (_, i) => `| row_${i} | ${'cell '.repeat(8)} |`),
    ].join('\n')
    expect(selectAttachmentChunkingPipeline('export.pdf', tableOnly)).toBe('structured')
    const tableResult = await buildAttachmentChunks(tableOnly, 'export.pdf')
    expect(tableResult.parents.length).toBeGreaterThan(1)
    expect(tableResult.parents[1].text.startsWith('| Name | Value |')).toBe(true)

    const trickyDoc = [
      '# Section A',
      '',
      'Prose mentioning the `<table>` element without closing tag should never swallow the rest.',
      '',
      '$$E = mc^2$$ followed by trailing explanation on the same line.',
      '',
      '````markdown',
      '```ts',
      'const x: string | number = 1',
      '```',
      '````',
      '',
      '# Section B',
      '',
      'After the outer four-backtick fence, headings still parse properly. '.repeat(8),
    ].join('\n')

    const trickyResult = await buildAttachmentChunks(trickyDoc, 'notes.md')
    expect(trickyResult.parents.some((parent) => parent.sectionPath === 'Section B')).toBe(true)
  })

  test('keeps shell script plain chunking identical across initial build and resume and handles skipped heading levels', async () => {
    const sh = ['# deploy comment', 'echo start', '', '# second comment', 'echo done'].join('\n')
    const shInitial = await buildAttachmentChunks(sh, 'deploy.sh')
    const shRebuilt = await buildChildChunksFromParents(shInitial.parents, 'deploy.sh')
    expect(shRebuilt).toEqual(shInitial.children)
    expect(shInitial.children.every((child) => child.sectionPath === undefined)).toBe(true)

    const skipped = [
      '# Top',
      '',
      'Intro text '.repeat(30),
      '',
      '### SubA',
      '',
      'Body A '.repeat(20),
      '',
      '### SubB',
      '',
      'Body B '.repeat(20),
    ].join('\n')
    const skippedInitial = await buildAttachmentChunks(skipped, 'skip.md')
    const skippedRebuilt = await buildChildChunksFromParents(skippedInitial.parents, 'skip.md')
    expect(skippedRebuilt).toEqual(skippedInitial.children)
    expect(skippedRebuilt.some((c) => c.sectionPath === 'Top > SubB')).toBe(true)
    expect(skippedRebuilt.some((c) => c.sectionPath === 'Top > SubA > SubB')).toBe(false)
  })
})
