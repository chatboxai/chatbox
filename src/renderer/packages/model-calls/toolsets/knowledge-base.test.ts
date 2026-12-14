import { attachToolOutputBudget, DEFAULT_TOOL_OUTPUT_BUDGET } from '@chatbox/core/generation/tool-output-budget'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const controller = vi.hoisted(() => ({
  search: vi.fn(),
  getFilesMeta: vi.fn(),
  readFileChunks: vi.fn(),
  listFilesPaginated: vi.fn(),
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

async function loadTool() {
  const { tools } = await getToolSet(3, 'Product Docs')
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
      'Result 1\nSource: manual.pdf\nFile ID: 7\nChunk: 3 (file has 12 chunks, 0–11)\nScore: 0.923\nText:\nHit.'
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
      'File: manual.pdf (ID 7, 12 chunks, 0–11)\nShowing chunks 4–5\n\n[Chunk 4]\nFour.\n\n[Chunk 5]\nFive.\n\n[Next chunk: 6]'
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
      chunks: [{ chunkIndex: 4, text: 'a'.repeat(1_000 - '[Chunk 4]\n'.length) }],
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
})
