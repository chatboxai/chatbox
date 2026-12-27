import { getCompactionBudget } from '@chatbox/core'
import { createModelMessageTokenCounter, estimateModelMessagesTokens, textTokenCounter } from '@chatbox/core/generation'
import {
  attachToolOutputBudget,
  DEFAULT_TOOL_OUTPUT_BUDGET,
  MIN_TOOL_OUTPUT_TOKENS,
  perCallToolOutputTokens,
  type ToolOutputBudget,
  withToolOutputBudgets,
} from '@chatbox/core/generation/tool-output-budget'
import type { SandboxProvider } from '@shared/sandbox-provider'
import type { Message } from '@shared/types'
import { uploadedFilePath } from '@shared/uploaded-file-tools'
import type { ModelMessage, ToolSet } from 'ai'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const { getStoreBlobMock } = vi.hoisted(() => ({ getStoreBlobMock: vi.fn() }))

vi.mock('@/lib/utils', () => ({
  getLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}))
vi.mock('@/platform', () => ({
  default: { type: 'desktop', sandboxKill: vi.fn(), getStoreBlob: getStoreBlobMock },
}))

import { buildCodeExecutionTools } from './code-execution'
import { buildFileTools } from './file'

const countText = textTokenCounter('default')
const countMessage = createModelMessageTokenCounter(countText)

type Execute = (input: unknown, options: unknown) => Promise<Record<string, unknown>>
type ToModelOutput = (options: { toolCallId: string; input: unknown; output: unknown }) => Promise<{ value: string }>

/** A ~20KB English report with its key figure mid-file, like the run5 attachments. */
function report(id: number): string[] {
  return Array.from({ length: 260 }, (_, index) =>
    index === 130
      ? `KEY FIGURE for report ${id}: revenue grew 42.7% year over year.`
      : `Report ${id} line ${index + 1}: the regional operations summary repeats long descriptive words here.`
  )
}

/** Mirrors the sandbox reader: 1-based offset, line limit, whole lines. */
function sandboxReader(files: Record<string, string[]>): SandboxProvider['readFileOut'] {
  return (path, options) => {
    const lines = files[path]
    const startLine = options?.offset ?? 1
    const selected = lines.slice(startLine - 1, startLine - 1 + (options?.limit ?? 500))
    return Promise.resolve({
      success: true,
      content: selected.join('\n'),
      startLine,
      endLine: startLine + selected.length - 1,
      totalLines: lines.length,
    })
  }
}

function createProvider(readFileOut: SandboxProvider['readFileOut']) {
  return {
    type: 'local' as const,
    init: vi.fn().mockResolvedValue({ success: true }),
    getStatus: vi.fn().mockResolvedValue({ initialized: true }),
    readFileOut: vi.fn(readFileOut),
    exec: vi.fn(),
  } as unknown as SandboxProvider
}

/** The run5 request: an 8.7K-character system prompt, a CJK summary handoff and four parallel reads. */
const run5Messages: ModelMessage[] = [
  { role: 'system', content: 'You are Chatbox in Work Mode. Follow the tool rules. '.repeat(165) },
  { role: 'user', content: '摘要：用户要求阅读四份报告并比较其中的关键数字，然后给出结论。'.repeat(20) },
]
const RUN5_TOOL_DEFINITION_TOKENS = 3_176

describe('tool output budgets for the run5 shape', () => {
  const files = { 'r1.txt': report(1), 'r2.txt': report(2), 'r3.txt': report(3), 'r4.txt': report(4) }
  const window = getCompactionBudget(16_384)
  if (!window) throw new Error('16K window budget missing')
  const requestTokens = estimateModelMessagesTokens(run5Messages, countMessage) + RUN5_TOOL_DEFINITION_TOKENS

  let provider: SandboxProvider
  beforeEach(() => {
    provider = createProvider(sandboxReader(files))
  })

  test('four parallel 20KB reads on a 16K window fit the round and continue at the next line', async () => {
    const { tools } = buildCodeExecutionTools({ sessionId: 's', files: [], provider })
    const budgeted = withToolOutputBudgets(tools as ToolSet, {
      countTokens: countText,
      getAvailableTokens: async (messages) =>
        window.usableTokens - estimateModelMessagesTokens([...messages], countMessage) - RUN5_TOOL_DEFINITION_TOKENS,
    })
    const read = budgeted.read_file.execute as Execute
    const toModelOutput = budgeted.read_file.toModelOutput as unknown as ToModelOutput

    const results = await Promise.all(
      Object.keys(files).map((path, index) =>
        read({ file_path: path }, { toolCallId: `r${index}`, messages: run5Messages })
      )
    )
    const outputs = await Promise.all(
      results.map((output, index) => toModelOutput({ toolCallId: `r${index}`, input: {}, output }))
    )

    expect(countText(report(1).join('\n'))).toBeGreaterThan(window.usableTokens / 4)
    const perCall = perCallToolOutputTokens(window.usableTokens - requestTokens, 4)
    const resultTokens = outputs.map((output) => countText(output.value))
    for (const tokens of resultTokens) expect(tokens).toBeLessThanOrEqual(perCall + 100)
    expect(requestTokens + resultTokens.reduce((sum, tokens) => sum + tokens, 0)).toBeLessThan(window.usableTokens)

    for (const [index, result] of results.entries()) {
      const lines = files[`r${index + 1}.txt` as keyof typeof files]
      const endLine = result.endLine as number
      expect(result.startLine).toBe(1)
      expect(endLine).toBeGreaterThan(0)
      expect(endLine).toBeLessThan(lines.length)
      expect(result.content).toBe(lines.slice(0, endLine).join('\n'))
      expect(outputs[index].value).toContain(`[Showing lines 1-${endLine} of ${lines.length}.]`)
      expect(outputs[index].value).toContain(`Use offset=${endLine + 1} to continue.`)
    }

    const first = results[0]
    const next = await read(
      { file_path: 'r1.txt', offset: (first.endLine as number) + 1 },
      { toolCallId: 'next', messages: run5Messages }
    )
    expect(next.startLine).toBe((first.endLine as number) + 1)
    expect((next.content as string).split('\n')[0]).toBe(files['r1.txt'][first.endLine as number])
  })

  test('four parallel reads of long CJK paragraphs still fit the round', async () => {
    const paragraph = (id: number) =>
      `报告${id}：${'本季度各区域的经营情况总体平稳，收入与成本均有所变化。'.repeat(80)}`.slice(0, 1997)
    const cjkFiles = Object.fromEntries(
      [1, 2, 3, 4].map((id) => [`c${id}.txt`, [`${paragraph(id)}...`, `${paragraph(id)}...`]])
    )
    provider = createProvider(sandboxReader(cjkFiles))
    const { tools } = buildCodeExecutionTools({ sessionId: 's', files: [], provider })
    const budgeted = withToolOutputBudgets(tools as ToolSet, {
      countTokens: countText,
      getAvailableTokens: async (messages) =>
        window.usableTokens - estimateModelMessagesTokens([...messages], countMessage) - RUN5_TOOL_DEFINITION_TOKENS,
    })
    const read = budgeted.read_file.execute as Execute
    const toModelOutput = budgeted.read_file.toModelOutput as unknown as ToModelOutput

    const results = await Promise.all(
      Object.keys(cjkFiles).map((path, index) =>
        read({ file_path: path }, { toolCallId: `c${index}`, messages: run5Messages })
      )
    )
    const outputs = await Promise.all(
      results.map((output, index) => toModelOutput({ toolCallId: `c${index}`, input: {}, output }))
    )

    expect(countText(cjkFiles['c1.txt'][0])).toBeGreaterThan(
      perCallToolOutputTokens(window.usableTokens - requestTokens, 4)
    )
    const roundTokens = outputs.reduce((sum, output) => sum + countText(output.value), 0)
    expect(requestTokens + roundTokens).toBeLessThan(window.usableTokens)
    for (const result of results) {
      expect(result.endLine).toBe(1)
      expect(result.truncatedLineCount).toBe(1)
      expect(result.hint).toContain('bounded character chunks')
    }
  })

  test('the same read without a window returns the whole report', async () => {
    const { tools } = buildCodeExecutionTools({ sessionId: 's', files: [], provider })
    const read = tools.read_file.execute as Execute

    const result = await read({ file_path: 'r1.txt' }, { toolCallId: 'r', messages: [] })

    expect(result.content).toBe(files['r1.txt'].join('\n'))
    expect(result.endLine).toBe(260)
    expect(result).not.toHaveProperty('hint')
  })
})

describe('read_file shortened-line accounting under a budget', () => {
  const shortened = `${'y'.repeat(1997)}...`
  const budget: ToolOutputBudget = { ...DEFAULT_TOOL_OUTPUT_BUDGET, maxTokens: 1200, countTokens: countText }

  function readWithShortenedLine(shortenedIndex: number) {
    const lines = report(5)
    lines[shortenedIndex] = shortened
    const provider = createProvider(async (path, options) => ({
      ...(await sandboxReader({ [path]: lines })(path, options)),
      truncatedLineCount: 1,
    }))
    const { tools } = buildCodeExecutionTools({ sessionId: 's', files: [], provider })
    return (tools.read_file.execute as Execute)(
      { file_path: 'r.txt' },
      attachToolOutputBudget({ toolCallId: 'r' }, budget)
    )
  }

  test('a shortened line past the cut does not suppress the continuation hint', async () => {
    const result = await readWithShortenedLine(199)

    const endLine = result.endLine as number
    expect(endLine).toBeLessThan(200)
    expect(result).not.toHaveProperty('truncatedLineCount')
    expect(result.hint).toBe(`Use offset=${endLine + 1} to continue.`)
  })

  test('a shortened line inside the kept lines is still reported', async () => {
    const result = await readWithShortenedLine(2)

    expect(result.endLine as number).toBeLessThan(260)
    expect(result.truncatedLineCount).toBe(1)
    expect(result.hint).toContain('1 returned line(s) were shortened')
  })
})

describe('uploaded-file read_file budget', () => {
  const fileKey = 'storage-key-report'
  const lines = report(9)
  const message = { id: 'm', role: 'user', contentParts: [], files: [{ id: 'f', name: 'r.txt', storageKey: fileKey }] }

  beforeEach(() => {
    getStoreBlobMock.mockResolvedValue(lines.join('\n'))
  })

  test('stops at a whole numbered line and points at the next offset', async () => {
    const { tools } = buildFileTools([message as unknown as Message])
    const read = tools.read_file.execute as Execute
    const toModelOutput = tools.read_file.toModelOutput as unknown as ToModelOutput
    const budget: ToolOutputBudget = { ...DEFAULT_TOOL_OUTPUT_BUDGET, maxTokens: 800, countTokens: countText }
    const input = { file_path: uploadedFilePath(fileKey), offset: 11 }

    const result = await read(input, attachToolOutputBudget({ toolCallId: 'u' }, budget))
    const output = await toModelOutput({ toolCallId: 'u', input, output: result })

    const linesRead = result.linesRead as number
    expect(linesRead).toBeGreaterThan(0)
    expect(linesRead).toBeLessThan(lines.length - 10)
    expect(countText(result.content as string)).toBeLessThanOrEqual(800)
    const returned = (result.content as string).split('\n')
    expect(returned[0]).toBe(`${'11'.padStart(6, ' ')}\t${lines[10]}`)
    expect(returned.at(-1)).toBe(`${String(10 + linesRead).padStart(6, ' ')}\t${lines[9 + linesRead]}`)
    expect(output.value).toContain(`Use offset=${11 + linesRead} to continue.`)
  })

  test.each([
    ['CJK', '本季度各区域的经营情况总体平稳，收入与成本均有所变化。'.repeat(1_200)],
    ['CJK Extension B', '𠀀𠀁𠀂𠀃𠀄𠀅𠀆𠀇'.repeat(2_000)],
  ])(
    'pages a single-line %s result over 30K characters back in full at the smallest budget',
    async (_label, result) => {
      expect(result.length).toBeGreaterThan(30_000)
      getStoreBlobMock.mockResolvedValue(result)
      const { tools } = buildFileTools([message as unknown as Message])
      const read = tools.read_file.execute as Execute
      const toModelOutput = tools.read_file.toModelOutput as unknown as ToModelOutput
      const budget: ToolOutputBudget = {
        ...DEFAULT_TOOL_OUTPUT_BUDGET,
        maxTokens: MIN_TOOL_OUTPUT_TOKENS,
        countTokens: countText,
      }

      const parts: string[] = []
      let offset = 1
      for (;;) {
        const input = { file_path: uploadedFilePath(fileKey), offset }
        const page = await read(input, attachToolOutputBudget({ toolCallId: 'u' }, budget))
        const output = await toModelOutput({ toolCallId: 'u', input, output: page })
        expect(countText(page.content as string)).toBeLessThanOrEqual(MIN_TOOL_OUTPUT_TOKENS)
        const linesRead = page.linesRead as number
        expect(linesRead).toBeGreaterThan(0)
        parts.push(...(page.content as string).split('\n').map((line) => line.replace(/^\s*\d+\t/, '')))
        offset += linesRead
        if (offset > (page.totalLines as number)) break
        expect(output.value).toContain(`Use offset=${offset} to continue.`)
      }

      expect(parts.join('')).toBe(result)
    }
  )

  test('keeps the normal page when it fits', async () => {
    const { tools } = buildFileTools([message as unknown as Message])
    const read = tools.read_file.execute as Execute

    const result = await read({ file_path: uploadedFilePath(fileKey) }, { toolCallId: 'u', messages: [] })

    expect(result.linesRead).toBe(lines.length)
  })
})

describe('code_execution output budget', () => {
  test.each([1_000, 1_001])('reports exactly the characters it leaves out (maxChars %i)', async (maxChars) => {
    const stdout = Array.from({ length: 3_000 }, (_, index) => String(index % 10)).join('')
    const provider = createProvider(sandboxReader({}))
    vi.mocked(provider.exec).mockResolvedValue({ stdout, stderr: '', exitCode: 0 })
    const { tools } = buildCodeExecutionTools({ sessionId: 's', files: [], provider })
    const run = tools.code_execution.execute as Execute

    const result = await run(
      { code: 'print()' },
      attachToolOutputBudget({ toolCallId: 'c' }, { ...DEFAULT_TOOL_OUTPUT_BUDGET, maxChars })
    )

    const match = /^([\s\S]*)\n\n\.\.\. \[truncated (\d+) characters\] \.\.\.\n\n([\s\S]*)$/.exec(
      result.stdout as string
    )
    if (!match) throw new Error('stdout was not shortened')
    const [, head, omitted, tail] = match
    expect(stdout.startsWith(head)).toBe(true)
    expect(stdout.endsWith(tail)).toBe(true)
    expect(head.length + Number(omitted) + tail.length).toBe(stdout.length)
  })

  test('keeps the head and tail of stdout within the call budget', async () => {
    const stdout = Array.from({ length: 800 }, (_, index) => `row ${index}`).join('\n')
    const provider = createProvider(sandboxReader({}))
    vi.mocked(provider.exec).mockResolvedValue({ stdout, stderr: '', exitCode: 0 })
    const { tools } = buildCodeExecutionTools({ sessionId: 's', files: [], provider })
    const run = tools.code_execution.execute as Execute
    const budget: ToolOutputBudget = { ...DEFAULT_TOOL_OUTPUT_BUDGET, maxTokens: 500, countTokens: countText }

    const result = await run({ code: 'print()' }, attachToolOutputBudget({ toolCallId: 'c' }, budget))

    const shortened = result.stdout as string
    expect(countText(shortened)).toBeLessThanOrEqual(560)
    expect(shortened.startsWith('row 0\n')).toBe(true)
    expect(shortened.endsWith('row 799')).toBe(true)
    expect(shortened).toMatch(/\[truncated \d+ characters\]/)
  })

  test('returns output that fits the budget unchanged', async () => {
    const budget: ToolOutputBudget = { ...DEFAULT_TOOL_OUTPUT_BUDGET, maxTokens: 500, countTokens: countText }
    const rows = Array.from({ length: 600 }, (_, index) => `row ${index}`)
    let stdout = ''
    for (const row of rows) {
      const next = stdout ? `${stdout}\n${row}` : row
      if (countText(next) > 500) break
      stdout = next
    }
    expect(countText(stdout)).toBeGreaterThan(490)
    const provider = createProvider(sandboxReader({}))
    vi.mocked(provider.exec).mockResolvedValue({ stdout, stderr: '', exitCode: 0 })
    const { tools } = buildCodeExecutionTools({ sessionId: 's', files: [], provider })

    const result = await (tools.code_execution.execute as Execute)(
      { code: 'print()' },
      attachToolOutputBudget({ toolCallId: 'c' }, budget)
    )

    expect(result.stdout).toBe(stdout)
  })

  test('stdout and stderr share one budget', async () => {
    const stdout = Array.from({ length: 800 }, (_, index) => `row ${index}`).join('\n')
    const stderr = Array.from({ length: 800 }, (_, index) => `warn ${index}`).join('\n')
    const provider = createProvider(sandboxReader({}))
    vi.mocked(provider.exec).mockResolvedValue({ stdout, stderr, exitCode: 0 })
    const { tools } = buildCodeExecutionTools({ sessionId: 's', files: [], provider })
    const budget: ToolOutputBudget = { ...DEFAULT_TOOL_OUTPUT_BUDGET, maxTokens: 500, countTokens: countText }

    const result = await (tools.code_execution.execute as Execute)(
      { code: 'print()' },
      attachToolOutputBudget({ toolCallId: 'c' }, budget)
    )

    expect(countText(`${result.stdout}${result.stderr}`)).toBeLessThanOrEqual(500)
    expect(result.stdout as string).toMatch(/^row 0\n[\s\S]*row 799$/)
    expect(result.stderr as string).toMatch(/^warn 0\n[\s\S]*warn 799$/)
  })
})
