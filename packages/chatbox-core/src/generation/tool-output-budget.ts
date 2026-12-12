import type { ModelMessage, ToolSet } from 'ai'

/** Characters a single tool call returns at most, whatever the model window. */
export const TOOL_OUTPUT_MAX_CHARS = 50_000
/** Share of the window left in a step that the step's tool results use together. */
export const TOOL_RESULTS_WINDOW_SHARE = 0.8
/** Smallest per-call budget, so a call still returns some content when the window is full. */
export const MIN_TOOL_OUTPUT_TOKENS = 512

/** Output limits for one tool call. Tools shorten their own output so continuation hints stay exact. */
export interface ToolOutputBudget {
  /** Estimated tokens the call may return; `Infinity` when the model window is unknown. */
  maxTokens: number
  maxChars: number
  countTokens(text: string): number
}

export const DEFAULT_TOOL_OUTPUT_BUDGET: ToolOutputBudget = {
  maxTokens: Number.POSITIVE_INFINITY,
  maxChars: TOOL_OUTPUT_MAX_CHARS,
  countTokens: () => 0,
}

const TOOL_OUTPUT_BUDGET_KEY = Symbol.for('chatbox.toolOutputBudget')

/** The budget attached to a tool call's execution options, or the absolute limit when none is. */
export function getToolOutputBudget(options: unknown): ToolOutputBudget {
  const budget = (options as { [TOOL_OUTPUT_BUDGET_KEY]?: ToolOutputBudget } | undefined)?.[TOOL_OUTPUT_BUDGET_KEY]
  return budget ?? DEFAULT_TOOL_OUTPUT_BUDGET
}

export function attachToolOutputBudget<T extends object>(options: T, budget: ToolOutputBudget): T {
  return { ...options, [TOOL_OUTPUT_BUDGET_KEY]: budget }
}

function fits(text: string, budget: ToolOutputBudget): boolean {
  return text.length <= budget.maxChars && budget.countTokens(text) <= budget.maxTokens
}

/** Largest `n` in [0, max] with `test(n)`, assuming `test` holds up to a point and fails after it. */
function largest(max: number, test: (n: number) => boolean): number {
  let low = 0
  let high = max
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (test(mid)) low = mid
    else high = mid - 1
  }
  return low
}

/** Largest length in [0, max] whose rendered output fits the budget. */
function fitRendered(max: number, budget: ToolOutputBudget, render: (length: number) => string): number {
  return largest(max, (length) => fits(render(length), budget))
}

/** Number of leading characters of `text` that fit the budget. */
export function fitTextHead(text: string, budget: ToolOutputBudget): number {
  return fitRendered(text.length, budget, (length) => text.slice(0, length))
}

/** Leading lines that fit the budget; when not even the first line fits, the head of that line. */
export function fitLines(lines: readonly string[], budget: ToolOutputBudget): string[] {
  const count = largest(lines.length, (n) => fits(lines.slice(0, n).join('\n'), budget))
  if (count > 0 || lines.length === 0) return lines.slice(0, count)
  return [lines[0].slice(0, fitTextHead(lines[0], budget))]
}

/**
 * Shortens stdout and stderr together to the longest previews that fit the budget, checking
 * the returned text itself. A stream gets the room the other does not use. `preview(text, n)`
 * returns `text` unchanged when it is at most `n` characters long.
 */
export function fitOutputStreams(
  streams: { stdout: string; stderr: string },
  budget: ToolOutputBudget,
  preview: (text: string, length: number) => string
): { stdout: string; stderr: string } {
  const { stdout, stderr } = streams
  if (fits(stdout + stderr, budget)) return streams
  const at = (length: number) => {
    const stdoutLength = Math.min(stdout.length, Math.max(Math.floor(length / 2), length - stderr.length))
    return { stdout: preview(stdout, stdoutLength), stderr: preview(stderr, length - stdoutLength) }
  }
  const length = fitRendered(stdout.length + stderr.length, budget, (n) => {
    const shortened = at(n)
    return shortened.stdout + shortened.stderr
  })
  return at(length)
}

export function perCallToolOutputTokens(availableTokens: number, parallelCalls: number): number {
  const share = (Math.max(0, availableTokens) * TOOL_RESULTS_WINDOW_SHARE) / parallelCalls
  return Math.max(MIN_TOOL_OUTPUT_TOKENS, Math.floor(share))
}

export interface ToolOutputBudgetOptions {
  /** Tokens the window has left after the step request `messages`, or null when the window is unknown. */
  getAvailableTokens(messages: readonly ModelMessage[]): Promise<number | null>
  countTokens(text: string): number
}

/**
 * Gives every executable tool a per-call output budget: the window left after the step
 * request, shared by the step's tool calls. The SDK starts a step's calls together with
 * the same `messages` array, so the calls that reach `execute` before the next macrotask
 * form one round.
 */
export function withToolOutputBudgets(tools: ToolSet, options: ToolOutputBudgetOptions): ToolSet {
  const rounds = new WeakMap<object, { calls: number; budget: Promise<ToolOutputBudget> }>()

  const budgetFor = (messages: readonly ModelMessage[]): Promise<ToolOutputBudget> => {
    const existing = rounds.get(messages)
    if (existing) {
      existing.calls += 1
      return existing.budget
    }
    const round = {
      calls: 1,
      budget: new Promise((resolve) => setTimeout(resolve, 0)).then(async (): Promise<ToolOutputBudget> => {
        rounds.delete(messages)
        const available = await options.getAvailableTokens(messages)
        if (available === null) return DEFAULT_TOOL_OUTPUT_BUDGET
        return {
          maxTokens: perCallToolOutputTokens(available, round.calls),
          maxChars: TOOL_OUTPUT_MAX_CHARS,
          countTokens: options.countTokens,
        }
      }),
    }
    rounds.set(messages, round)
    return round.budget
  }

  const wrapped: ToolSet = {}
  for (const [name, toolValue] of Object.entries(tools)) {
    const execute = toolValue.execute
    wrapped[name] = execute
      ? ({
          ...toolValue,
          execute: async (input: unknown, executionOptions: Parameters<typeof execute>[1]) => {
            const budget = executionOptions?.messages
              ? await budgetFor(executionOptions.messages)
              : DEFAULT_TOOL_OUTPUT_BUDGET
            return execute(input, attachToolOutputBudget(executionOptions, budget))
          },
        } as ToolSet[string])
      : toolValue
  }
  return wrapped
}
