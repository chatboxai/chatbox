import type { LanguageModelV4, LanguageModelV4StreamPart, LanguageModelV4Usage } from '@ai-sdk/provider'
import { wrapLanguageModel } from 'ai'
import type { ReportedTokenUsage } from '../token-usage/ledger'

export type ModelCallScenario =
  | 'chat'
  | 'naming'
  | 'compaction'
  | 'agent_mode_suggestion'
  | 'voice_correction'
  | 'ocr'
  | 'kb_ocr'
  | 'command_check'
  | 'tool_planning'
  | 'model_test'

export type TokenUsageCallType = ModelCallScenario | 'agent'

export interface TokenUsageEvent {
  providerId: string
  modelId: string
  callType: TokenUsageCallType
  usage?: ReportedTokenUsage
  time?: number
  id?: string
}

export interface TokenUsageRecorder {
  record(event: TokenUsageEvent): void
}

export interface TokenUsageTarget {
  recorder: TokenUsageRecorder
  providerId: string
  modelId: string
  callType: TokenUsageCallType
}

type RawUsage = Record<string, unknown>

function isRecord(value: unknown): value is RawUsage {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function tokenCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function firstCount(...values: unknown[]): number | undefined {
  for (const value of values) {
    const count = tokenCount(value)
    if (count !== undefined) return count
  }
  return undefined
}

function nested(raw: RawUsage, key: string, field: string): unknown {
  const value = raw[key]
  return isRecord(value) ? value[field] : undefined
}

function sum(...values: (number | undefined)[]): number | undefined {
  return values.some((value) => value !== undefined)
    ? values.reduce<number>((total, value) => total + (value ?? 0), 0)
    : undefined
}

function rawInputTokens(raw: RawUsage): number | undefined {
  const anthropicInput = tokenCount(raw.input_tokens)
  if (anthropicInput !== undefined && ('cache_read_input_tokens' in raw || 'cache_creation_input_tokens' in raw)) {
    return (
      anthropicInput +
      (tokenCount(raw.cache_read_input_tokens) ?? 0) +
      (tokenCount(raw.cache_creation_input_tokens) ?? 0)
    )
  }
  return firstCount(raw.prompt_tokens, raw.input_tokens, raw.promptTokenCount)
}

function rawOutputTokens(raw: RawUsage): number | undefined {
  if ('candidatesTokenCount' in raw || 'thoughtsTokenCount' in raw) {
    return sum(tokenCount(raw.candidatesTokenCount), tokenCount(raw.thoughtsTokenCount))
  }
  return firstCount(raw.completion_tokens, raw.output_tokens)
}

function rawCacheReadTokens(raw: RawUsage): number | undefined {
  const cached = firstCount(
    nested(raw, 'prompt_tokens_details', 'cached_tokens'),
    nested(raw, 'input_tokens_details', 'cached_tokens'),
    raw.prompt_cache_hit_tokens,
    raw.cache_read_input_tokens,
    raw.cachedContentTokenCount
  )
  if (cached !== undefined) return cached
  return 'promptTokenCount' in raw ? 0 : undefined
}

function rawCacheWriteTokens(raw: RawUsage): number | undefined {
  return firstCount(raw.cache_creation_input_tokens, nested(raw, 'prompt_tokens_details', 'cache_write_tokens'))
}

function rawReasoningTokens(raw: RawUsage): number | undefined {
  return firstCount(
    nested(raw, 'completion_tokens_details', 'reasoning_tokens'),
    nested(raw, 'output_tokens_details', 'reasoning_tokens'),
    raw.thoughtsTokenCount
  )
}

export function toReportedUsage(usage: LanguageModelV4Usage | undefined): ReportedTokenUsage | undefined {
  if (!usage) return undefined
  const raw = isRecord(usage.raw) ? usage.raw : {}
  const inputTokens = tokenCount(usage.inputTokens.total) ?? rawInputTokens(raw)
  const outputTokens = tokenCount(usage.outputTokens.total) ?? rawOutputTokens(raw)
  if (inputTokens === undefined && outputTokens === undefined) return undefined
  const sdkCacheRead = tokenCount(usage.inputTokens.cacheRead)
  let cachedInputTokens = sdkCacheRead !== undefined && sdkCacheRead > 0 ? sdkCacheRead : rawCacheReadTokens(raw)
  let cacheWriteTokens = tokenCount(usage.inputTokens.cacheWrite) ?? rawCacheWriteTokens(raw)
  if (cachedInputTokens !== undefined && (inputTokens === undefined || cachedInputTokens > inputTokens)) {
    cachedInputTokens = undefined
  }
  if (
    cacheWriteTokens !== undefined &&
    (inputTokens === undefined || (cachedInputTokens ?? 0) + cacheWriteTokens > inputTokens)
  ) {
    cacheWriteTokens = undefined
  }
  return {
    inputTokens,
    outputTokens,
    reasoningTokens: tokenCount(usage.outputTokens.reasoning) ?? rawReasoningTokens(raw),
    cachedInputTokens,
    cacheWriteTokens,
  }
}

function report(target: TokenUsageTarget, usage: ReportedTokenUsage | undefined): void {
  try {
    target.recorder.record({
      providerId: target.providerId,
      modelId: target.modelId,
      callType: target.callType,
      usage,
    })
  } catch (error) {
    console.warn('Failed to record token usage', error)
  }
}

interface PartReader {
  read(): Promise<{ done: true; value?: undefined } | { done: false; value: LanguageModelV4StreamPart }>
  cancel(reason?: unknown): Promise<void>
}

interface PartStreamController {
  enqueue(part: LanguageModelV4StreamPart): void
  close(): void
  error(error: unknown): void
}

type PartStreamConstructor = new (source: {
  pull(controller: PartStreamController): Promise<void>
  cancel(reason?: unknown): Promise<void>
}) => unknown

function observeStream<S>(
  stream: S,
  signal: AbortSignal | undefined,
  settle: (usage: ReportedTokenUsage | undefined) => void
): S {
  const reader = (stream as S & { getReader(): PartReader }).getReader()
  let settled = false
  const finish = (usage: ReportedTokenUsage | undefined) => {
    if (settled) return
    settled = true
    settle(usage)
  }
  signal?.addEventListener('abort', () => finish(undefined), { once: true })
  const Readable = (globalThis as typeof globalThis & { ReadableStream: PartStreamConstructor }).ReadableStream
  return new Readable({
    async pull(controller) {
      let next: Awaited<ReturnType<PartReader['read']>>
      try {
        next = await reader.read()
      } catch (error) {
        finish(undefined)
        controller.error(error)
        return
      }
      if (next.done) {
        finish(undefined)
        controller.close()
        return
      }
      if (next.value.type === 'finish') finish(toReportedUsage(next.value.usage))
      controller.enqueue(next.value)
    },
    cancel(reason) {
      finish(undefined)
      return reader.cancel(reason)
    },
  }) as S
}

export function withTokenUsageRecording(model: LanguageModelV4, target: TokenUsageTarget): LanguageModelV4 {
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: 'v4',
      wrapGenerate: async ({ doGenerate }) => {
        try {
          const result = await doGenerate()
          report(target, toReportedUsage(result.usage))
          return result
        } catch (error) {
          report(target, undefined)
          throw error
        }
      },
      wrapStream: async ({ doStream, params }) => {
        let result: Awaited<ReturnType<typeof doStream>>
        try {
          result = await doStream()
        } catch (error) {
          report(target, undefined)
          throw error
        }
        return { ...result, stream: observeStream(result.stream, params.abortSignal, (usage) => report(target, usage)) }
      },
    },
  })
}
