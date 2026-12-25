import { attachToolOutputBudget, DEFAULT_TOOL_OUTPUT_BUDGET } from '@chatbox/core/generation/tool-output-budget'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const controller = vi.hoisted(() => ({
  search: vi.fn(),
  getFilesMeta: vi.fn(),
  readFileChunks: vi.fn(),
  listFilesPaginated: vi.fn(),
  getFileOutline: vi.fn(),
}))

vi.mock('@/platform', () => ({
  default: { getKnowledgeBaseController: () => controller },
}))

import { getToolSet } from './knowledge-base'

type TestTool = {
  description: string
  execute: (input: unknown, options: unknown) => Promise<unknown>
  toModelOutput: (options: { toolCallId: string; input: unknown; output: unknown }) => unknown
}

function kbFile(id: number, filename: string, chunkCount: number, status = 'done') {
  return { id, filename, chunk_count: chunkCount, status }
}

function fileMeta(id: number, filename: string, chunkCount: number, status = 'done', totalChunks = chunkCount) {
  return { id, filename, chunkCount, totalChunks, status }
}

async function loadTool(kbs = [{ id: 3, name: 'Product Docs' }]) {
  const { tools } = await getToolSet(kbs)
  return tools.knowledge_base as unknown as TestTool
}

async function run(input: Record<string, unknown>) {
  const tool = await loadTool()
  const output = await tool.execute(input, {})
  return { output, text: (tool.toModelOutput({ toolCallId: 'call-1', input, output }) as { value: string }).value }
}

beforeEach(() => {
  vi.clearAllMocks()
  controller.listFilesPaginated.mockResolvedValue([kbFile(7, 'manual.pdf', 12), kbFile(8, 'draft.md', 0, 'processing')])
})

describe('knowledge_base tool', () => {
  test('description names the knowledge base and its ready files', async () => {
    const tool = await loadTool()
    expect(tool.description).toContain('"Product Docs"')
    expect(tool.description).toContain('- "manual.pdf"')
    expect(tool.description).not.toContain('draft.md')
    expect(tool.description).toContain('Use list and outline to locate sources.')
    expect(tool.description).toContain('call read or search to get its Citation link before citing it')
    expect(tool.description).toContain('Never substitute a local path, a file:// link, or an ordinary URL')
    expect(controller.listFilesPaginated).toHaveBeenCalledWith(3, 0, 50)
  })

  test('search results carry the file ID, chunk index and file length', async () => {
    controller.search.mockResolvedValue([
      {
        id: 1,
        fileId: 7,
        filename: 'manual.pdf',
        mimeType: 'application/pdf',
        chunkIndex: 3,
        score: 0.92345,
        text: 'Hit.',
      },
    ])
    controller.getFilesMeta.mockResolvedValue([fileMeta(7, 'manual.pdf', 12)])

    const { text } = await run({ command: 'search', query: 'refund policy' })

    expect(controller.search).toHaveBeenCalledWith(3, 'refund policy')
    expect(text).toBe(
      'Result 1\nSource: manual.pdf\nFile ID: 7\nChunk: 3 (file has 12 chunks, 0–11)\nScore: 0.923\nCitation: [manual.pdf](kb:3/7/3)\nText:\nHit.'
    )
  })

  test('search still returns hits when file metadata cannot be read', async () => {
    controller.search.mockResolvedValue([
      {
        id: 1,
        fileId: 7,
        filename: 'manual.pdf',
        mimeType: 'application/pdf',
        chunkIndex: 3,
        score: 0.5,
        text: 'Hit.',
      },
    ])
    controller.getFilesMeta.mockRejectedValue(new Error('db busy'))

    const { text } = await run({ command: 'search', query: 'refund' })

    expect(text).toContain('File ID: 7\nChunk: 3\n')
  })

  test('search keeps the results that fit the call budget and says how many were omitted', async () => {
    controller.search.mockResolvedValue(
      ['a', 'b', 'c'].map((letter, index) => ({
        id: index,
        fileId: 7,
        filename: 'manual.pdf',
        mimeType: 'application/pdf',
        chunkIndex: index,
        score: 0.5,
        text: letter.repeat(600),
      }))
    )
    controller.getFilesMeta.mockResolvedValue([fileMeta(7, 'manual.pdf', 12)])
    const tool = await loadTool()
    const input = { command: 'search', query: 'refund' }

    const output = await tool.execute(
      input,
      attachToolOutputBudget({ toolCallId: 'call-1', messages: [] }, { ...DEFAULT_TOOL_OUTPUT_BUDGET, maxChars: 1_000 })
    )
    const { value } = tool.toModelOutput({ toolCallId: 'call-1', input, output }) as { value: string }

    expect(output).toMatchObject({ results: [{ chunkIndex: 0, text: 'a'.repeat(600) }], omittedResults: 2 })
    expect(value).toContain(
      '[Output limit reached: 2 more results were omitted; search again with a narrower query to see them, or read nearby chunks of the files shown.]'
    )
  })

  test("search counts each result's metadata against the call budget", async () => {
    controller.search.mockResolvedValue(
      Array.from({ length: 20 }, (_, index) => ({
        id: index,
        fileId: 7,
        filename: 'manual.pdf',
        mimeType: 'application/pdf',
        chunkIndex: index,
        score: 0.5,
        text: `refund policy ${index}`,
      }))
    )
    controller.getFilesMeta.mockResolvedValue([fileMeta(7, 'manual.pdf', 12)])
    const tool = await loadTool()
    const input = { command: 'search', query: 'refund' }

    const output = await tool.execute(
      input,
      attachToolOutputBudget({ toolCallId: 'call-1', messages: [] }, { ...DEFAULT_TOOL_OUTPUT_BUDGET, maxChars: 1_000 })
    )
    const { value } = tool.toModelOutput({ toolCallId: 'call-1', input, output }) as { value: string }

    const [results, notice] = value.split('\n\n[Output limit reached: ')
    expect(results.length).toBeLessThanOrEqual(1_000)
    expect(notice).toMatch(/^\d+ more results were omitted/)
  })

  test('read returns a consecutive range and points to the next chunk', async () => {
    controller.getFilesMeta.mockResolvedValue([fileMeta(7, 'manual.pdf', 12)])
    controller.readFileChunks.mockResolvedValue([
      { fileId: 7, filename: 'manual.pdf', chunkIndex: 4, text: 'Four.' },
      { fileId: 7, filename: 'manual.pdf', chunkIndex: 5, text: 'Five.' },
    ])

    const { text } = await run({ command: 'read', fileId: 7, chunkIndex: 4, count: 2 })

    expect(controller.readFileChunks).toHaveBeenCalledWith(3, [
      { fileId: 7, chunkIndex: 4 },
      { fileId: 7, chunkIndex: 5 },
    ])
    expect(text).toBe(
      'File: manual.pdf (ID 7, 12 chunks, 0–11)\nShowing chunks 4–5\n\n[Chunk 4] Citation: [manual.pdf](kb:3/7/4)\nFour.\n\n[Chunk 5] Citation: [manual.pdf](kb:3/7/5)\nFive.\n\n[Next chunk: 6]'
    )
  })

  test('read keeps the chunks that fit the call budget and points to the next one', async () => {
    controller.getFilesMeta.mockResolvedValue([fileMeta(7, 'manual.pdf', 12)])
    controller.readFileChunks.mockResolvedValue([
      { fileId: 7, filename: 'manual.pdf', chunkIndex: 4, text: 'a'.repeat(600) },
      { fileId: 7, filename: 'manual.pdf', chunkIndex: 5, text: 'b'.repeat(600) },
    ])
    const tool = await loadTool()
    const input = { command: 'read', fileId: 7, chunkIndex: 4, count: 2 }

    const output = await tool.execute(
      input,
      attachToolOutputBudget({ toolCallId: 'call-1', messages: [] }, { ...DEFAULT_TOOL_OUTPUT_BUDGET, maxChars: 1_000 })
    )
    const { value } = tool.toModelOutput({ toolCallId: 'call-1', input, output }) as { value: string }

    expect(output).toMatchObject({ chunks: [{ chunkIndex: 4 }], limitReached: true })
    expect(value).toContain('Showing chunks 4–4')
    expect(value).toContain('[Output limit reached before the requested count.]\n\n[Next chunk: 5]')
  })

  test('read counts each chunk label against the call budget', async () => {
    controller.getFilesMeta.mockResolvedValue([fileMeta(7, 'manual.pdf', 30)])
    controller.readFileChunks.mockResolvedValue(
      Array.from({ length: 20 }, (_, index) => ({
        fileId: 7,
        filename: 'manual.pdf',
        chunkIndex: index,
        text: `refund policy paragraph ${index} `.padEnd(40, '.'),
      }))
    )
    const tool = await loadTool()
    const input = { command: 'read', fileId: 7, chunkIndex: 0, count: 20 }

    const output = (await tool.execute(
      input,
      attachToolOutputBudget({ toolCallId: 'call-1', messages: [] }, { ...DEFAULT_TOOL_OUTPUT_BUDGET, maxChars: 1_000 })
    )) as { chunks: Array<{ chunkIndex: number; text: string }>; limitReached?: true }

    expect(output.limitReached).toBe(true)
    const body = output.chunks.map((chunk) => `[Chunk ${chunk.chunkIndex}]\n${chunk.text}`).join('\n\n')
    expect(body.length).toBeLessThanOrEqual(1_000)
  })

  test('read shortens a first chunk too long for the call budget and says the rest cannot be read', async () => {
    controller.getFilesMeta.mockResolvedValue([fileMeta(7, 'manual.pdf', 12)])
    controller.readFileChunks.mockResolvedValue([
      { fileId: 7, filename: 'manual.pdf', chunkIndex: 4, text: 'a'.repeat(1_500) },
      { fileId: 7, filename: 'manual.pdf', chunkIndex: 5, text: 'b'.repeat(600) },
    ])
    const tool = await loadTool()
    const input = { command: 'read', fileId: 7, chunkIndex: 4, count: 2 }

    const output = await tool.execute(
      input,
      attachToolOutputBudget({ toolCallId: 'call-1', messages: [] }, { ...DEFAULT_TOOL_OUTPUT_BUDGET, maxChars: 1_000 })
    )
    const { value } = tool.toModelOutput({ toolCallId: 'call-1', input, output }) as { value: string }

    expect(output).toMatchObject({
      chunks: [{ chunkIndex: 4, text: 'a'.repeat(1_000 - '[Chunk 4] Citation: [manual.pdf](kb:3/7/4)\n'.length) }],
      shortened: true,
    })
    expect(value).toContain(
      '[Output limit reached: chunk 4 was shortened; the rest of it cannot be read through this tool.]\n\n[Next chunk: 5]'
    )
  })

  test('read stops at the end of the file', async () => {
    controller.getFilesMeta.mockResolvedValue([fileMeta(7, 'manual.pdf', 12)])
    controller.readFileChunks.mockResolvedValue([{ fileId: 7, filename: 'manual.pdf', chunkIndex: 11, text: 'Last.' }])

    const { text } = await run({ command: 'read', fileId: 7, chunkIndex: 11 })

    expect(controller.readFileChunks).toHaveBeenCalledWith(3, [{ fileId: 7, chunkIndex: 11 }])
    expect(text).toMatch(/\[End of file\]$/)
  })

  test('read does not report the end of a file that is still being indexed', async () => {
    controller.getFilesMeta.mockResolvedValue([fileMeta(7, 'manual.pdf', 4, 'paused', 12)])
    controller.readFileChunks.mockResolvedValue([
      { fileId: 7, filename: 'manual.pdf', chunkIndex: 2, text: 'Two.' },
      { fileId: 7, filename: 'manual.pdf', chunkIndex: 3, text: 'Three.' },
    ])

    const { text } = await run({ command: 'read', fileId: 7, chunkIndex: 2 })

    expect(controller.readFileChunks).toHaveBeenCalledWith(3, [
      { fileId: 7, chunkIndex: 2 },
      { fileId: 7, chunkIndex: 3 },
    ])
    expect(text).toContain('File: manual.pdf (ID 7, status paused, only 4 of 12 chunks indexed)')
    expect(text).toMatch(/\[End of the indexed chunks\. The rest of the file is not indexed \(status paused\)\.\]$/)
    expect((await run({ command: 'read', fileId: 7, chunkIndex: 4 })).text).toBe(
      'Error: Chunk 4 is not available: manual.pdf has status paused, only 4 of 12 chunks indexed.'
    )
  })

  test('read reports unknown files and out-of-range chunks', async () => {
    controller.getFilesMeta.mockResolvedValueOnce([])
    expect((await run({ command: 'read', fileId: 99 })).text).toBe('Error: No file with ID 99 in this knowledge base.')

    controller.getFilesMeta.mockResolvedValueOnce([fileMeta(7, 'manual.pdf', 12)])
    expect((await run({ command: 'read', fileId: 7, chunkIndex: 12 })).text).toBe(
      'Error: Chunk 12 is not available: manual.pdf has 12 chunks, 0–11.'
    )
    expect(controller.readFileChunks).not.toHaveBeenCalled()
  })

  test('list pages by offset and reports more pages', async () => {
    const tool = await loadTool()
    controller.listFilesPaginated.mockResolvedValue(
      Array.from({ length: 50 }, (_, index) => kbFile(100 + index, `doc-${index}.md`, 1))
    )

    const input = { command: 'list', page: 2 }
    const output = await tool.execute(input, {})
    const text = (tool.toModelOutput({ toolCallId: 'call-1', input, output }) as { value: string }).value

    expect(controller.listFilesPaginated).toHaveBeenLastCalledWith(3, 100, 50)
    expect(text).toContain('- ID 100: doc-0.md (1 chunks)')
    expect(text).toMatch(/More files: list page 3\.$/)
  })

  test('outline returns section hierarchy with chunk ranges and pages', async () => {
    controller.getFileOutline.mockResolvedValue({
      kbId: 3,
      fileId: 7,
      filename: 'manual.pdf',
      totalBlocks: 12,
      sections: [
        { sectionPath: 'Getting Started', startBlock: 0, endBlock: 2, pageStart: 1, pageEnd: 2 },
        { sectionPath: 'Billing > Refunds', startBlock: 3, endBlock: 3, pageStart: 3, pageEnd: 3 },
      ],
    })

    const { text } = await run({ command: 'outline', fileId: 7 })
    expect(controller.getFileOutline).toHaveBeenCalledWith(3, 7)
    expect(text).toContain('File: manual.pdf (ID 7, 12 chunks, 0–11)')
    expect(text).toContain('- Getting Started (chunks 0–2, Pages 1-2)')
    expect(text).toContain('- Billing > Refunds (chunk 3, Page 3)')
    expect(text).toContain('Call read on the relevant chunk to get its Citation link before citing it.')
    expect(text).not.toContain('](kb:')
  })

  test('list prefers block_count over child chunk_count when available', async () => {
    controller.listFilesPaginated.mockResolvedValue([
      { id: 10, filename: 'v2.md', chunk_count: 42, block_count: 11, status: 'done' },
    ])
    const { text } = await run({ command: 'list', page: 0 })
    expect(text).toBe('- ID 10: v2.md (11 chunks)')
  })

  test('supports multiple knowledge bases in one tool, scopes kbIds, and resolves file owners on read', async () => {
    controller.listFilesPaginated.mockImplementation(async (kbId: number) =>
      kbId === 3 ? [kbFile(7, 'manual.pdf', 12)] : [kbFile(9, 'runbook.md', 6)]
    )
    const tool = await loadTool([
      { id: 3, name: 'Product Docs' },
      { id: 5, name: 'Ops Runbooks' },
    ])

    expect(tool.description).toContain('2 knowledge bases attached')
    expect(tool.description).toContain('"Product Docs" (KB ID 3)')
    expect(tool.description).toContain('"Ops Runbooks" (KB ID 5)')
    expect(tool.description).toContain(
      'If a knowledge base citation does not open its excerpt, call read or search again'
    )

    const unauthorized = (await tool.execute({ command: 'search', query: 'secret', kbIds: [3, 99] }, {})) as {
      error?: string
    }
    expect(unauthorized.error).toContain('99')

    controller.search.mockResolvedValue([])
    await tool.execute({ command: 'search', query: 'empty filter', fileIds: [] }, {})
    expect(controller.search).toHaveBeenCalledWith(3, 'empty filter', { fileIds: [] })

    controller.getFilesMeta.mockImplementation(async (kbId: number, fileIds: number[]) =>
      kbId === 5 && fileIds.includes(9) ? [fileMeta(9, 'runbook.md', 6)] : []
    )
    controller.readFileChunks.mockResolvedValue([
      { fileId: 9, filename: 'runbook.md', chunkIndex: 1, text: 'Restart.' },
    ])

    const readOutput = await tool.execute({ command: 'read', fileId: 9, chunkIndex: 1, count: 1 }, {})
    expect(controller.readFileChunks).toHaveBeenCalledWith(5, [{ fileId: 9, chunkIndex: 1 }])
    expect(readOutput).toMatchObject({ kbId: 5, kbName: 'Ops Runbooks', fileId: 9 })
  })

  test('includes verbatim kb citation links in search and read model outputs', async () => {
    controller.search.mockResolvedValue([
      {
        kbId: 3,
        kbName: 'Product Docs',
        fileId: 7,
        filename: 'manual.pdf',
        chunkIndex: 4,
        text: 'Press and hold reset for 10s.',
        score: 0.92,
      },
    ])
    controller.getFilesMeta.mockResolvedValue([fileMeta(7, 'manual.pdf', 12)])
    controller.readFileChunks.mockResolvedValue([
      { fileId: 7, filename: 'manual.pdf', chunkIndex: 5, text: 'Wait for green LED.' },
    ])

    const searchResult = await run({ command: 'search', query: 'reset' })
    expect(searchResult.text).toContain('Citation: [manual.pdf](kb:3/7/4)')

    const readResult = await run({ command: 'read', fileId: 7, chunkIndex: 5, count: 1 })
    expect(readResult.text).toContain('Citation: [manual.pdf](kb:3/7/5)')
  })
})
