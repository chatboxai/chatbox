import type { LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { isStepCount, jsonSchema, type ModelMessage, simulateReadableStream, streamText, type ToolSet } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it, vi } from 'vitest'
import { textTokenCounter } from './mid-run-compaction'
import {
  DEFAULT_TOOL_OUTPUT_BUDGET,
  fitLines,
  fitTextHead,
  getToolOutputBudget,
  MIN_TOOL_OUTPUT_TOKENS,
  TOOL_OUTPUT_MAX_CHARS,
  type ToolOutputBudget,
  withToolOutputBudgets,
} from './tool-output-budget'

const countTokens = textTokenCounter('default')

function probeTools(received: ToolOutputBudget[]): ToolSet {
  return {
    read: {
      inputSchema: { type: 'object' },
      execute: (_input: unknown, options: unknown) => {
        received.push(getToolOutputBudget(options))
        return Promise.resolve('ok')
      },
    },
  } as unknown as ToolSet
}

function execute(tools: ToolSet, options: Record<string, unknown>) {
  const run = tools.read.execute as (input: unknown, options: unknown) => Promise<unknown>
  return run({}, options)
}

describe('tool output budget fitting', () => {
  it('applies the absolute character limit when no budget is attached', () => {
    expect(getToolOutputBudget({ toolCallId: 'a' })).toBe(DEFAULT_TOOL_OUTPUT_BUDGET)
    expect(fitTextHead('x'.repeat(TOOL_OUTPUT_MAX_CHARS + 10), DEFAULT_TOOL_OUTPUT_BUDGET)).toBe(TOOL_OUTPUT_MAX_CHARS)
  })

  it('keeps whole leading lines within the token budget', () => {
    const budget = { ...DEFAULT_TOOL_OUTPUT_BUDGET, maxTokens: 500, countTokens }
    const lines = Array.from({ length: 400 }, (_, index) => `${index} ${'word '.repeat(10)}`)
    const kept = fitLines(lines, budget)
    expect(kept).toEqual(lines.slice(0, kept.length))
    expect(countTokens(kept.join('\n'))).toBeLessThanOrEqual(500)
    expect(countTokens(lines.slice(0, kept.length + 1).join('\n'))).toBeGreaterThan(500)
  })

  it('returns the head of a first line that does not fit on its own', () => {
    const budget = { ...DEFAULT_TOOL_OUTPUT_BUDGET, maxTokens: 500, countTokens }
    const paragraph = '这是一段很长的中文报告段落，'.repeat(140)

    const [head, ...rest] = fitLines([paragraph, 'next'], budget)

    expect(rest).toEqual([])
    expect(paragraph.startsWith(head)).toBe(true)
    expect(countTokens(head)).toBeLessThanOrEqual(500)
  })
})

describe('withToolOutputBudgets', () => {
  it('splits the window left in a step between the calls the step runs together', async () => {
    const received: ToolOutputBudget[] = []
    const getAvailableTokens = vi.fn(async () => 10_000)
    const tools = withToolOutputBudgets(probeTools(received), { getAvailableTokens, countTokens })
    const messages: ModelMessage[] = [{ role: 'user', content: 'task' }]

    await Promise.all([1, 2, 3, 4].map((id) => execute(tools, { toolCallId: `c${id}`, messages })))
    await execute(tools, { toolCallId: 'later', messages })

    expect(getAvailableTokens).toHaveBeenCalledTimes(2)
    expect(received.map((entry) => entry.maxTokens)).toEqual([2000, 2000, 2000, 2000, 8000])
  })

  // The SDK starts a step's tool calls together at the end of the model call, however far apart they stream in.
  it.each([0, 20])(
    'counts the tool calls the AI SDK runs together in one step (%ims between chunks)',
    async (chunkDelayInMs) => {
      const received: ToolOutputBudget[] = []
      const getAvailableTokens = vi.fn(async () => 10_000)
      const tools = withToolOutputBudgets(
        {
          read: {
            inputSchema: jsonSchema({ type: 'object' }),
            execute: (_input: unknown, options: unknown) => {
              received.push(getToolOutputBudget(options))
              return Promise.resolve('ok')
            },
          },
        } as unknown as ToolSet,
        { getAvailableTokens, countTokens }
      )
      const usage = {
        inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 1, text: 1, reasoning: 0 },
      }
      let step = 0
      const model = new MockLanguageModelV4({
        doStream: () => {
          step += 1
          const chunks: LanguageModelV4StreamPart[] =
            step === 1
              ? [
                  { type: 'stream-start', warnings: [] },
                  ...[1, 2, 3, 4].map(
                    (id): LanguageModelV4StreamPart => ({
                      type: 'tool-call',
                      toolCallId: `r${id}`,
                      toolName: 'read',
                      input: '{}',
                    })
                  ),
                  { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage },
                ]
              : [
                  { type: 'stream-start', warnings: [] },
                  { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
                ]
          return Promise.resolve({ stream: simulateReadableStream({ chunks, chunkDelayInMs }) })
        },
      })

      await streamText({ model, prompt: 'Read four reports', tools, stopWhen: isStepCount(2) }).consumeStream()

      expect(getAvailableTokens).toHaveBeenCalledOnce()
      expect(received.map((entry) => entry.maxTokens)).toEqual([2000, 2000, 2000, 2000])
    }
  )

  it('keeps a minimum budget when the window is full and the absolute limit when it is unknown', async () => {
    const received: ToolOutputBudget[] = []
    const full = withToolOutputBudgets(probeTools(received), { getAvailableTokens: async () => -500, countTokens })
    const unknown = withToolOutputBudgets(probeTools(received), { getAvailableTokens: async () => null, countTokens })

    await execute(full, { toolCallId: 'a', messages: [] })
    await execute(unknown, { toolCallId: 'b', messages: [] })

    expect(received[0].maxTokens).toBe(MIN_TOOL_OUTPUT_TOKENS)
    expect(received[1]).toBe(DEFAULT_TOOL_OUTPUT_BUDGET)
  })

  it('passes the original options through', async () => {
    const run = vi.fn(async (_input: unknown, _options: unknown) => 'ok')
    const tools = withToolOutputBudgets(
      { run: { inputSchema: { type: 'object' }, execute: run } } as unknown as ToolSet,
      {
        getAvailableTokens: async () => null,
        countTokens,
      }
    )
    const abortSignal = new AbortController().signal

    await (tools.run.execute as (input: unknown, options: unknown) => Promise<unknown>)(
      { q: 1 },
      { toolCallId: 'a', messages: [], abortSignal, approved: true }
    )

    expect(run).toHaveBeenCalledWith(
      { q: 1 },
      expect.objectContaining({ toolCallId: 'a', abortSignal, approved: true })
    )
  })
})
