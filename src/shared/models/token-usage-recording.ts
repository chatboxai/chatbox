import type { LanguageModelV4, LanguageModelV4StreamPart } from '@ai-sdk/provider'
import { wrapLanguageModel } from 'ai'
import type { ReportedTokenUsage } from '../token-usage/ledger'
import type { ModelCallScenario } from './model-call-telemetry'

export type TokenUsageCallType = ModelCallScenario | 'agent'

export interface TokenUsageEvent {
  providerId: string
  modelId: string
  callType: TokenUsageCallType
  usage?: ReportedTokenUsage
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

type FinishPart = Extract<LanguageModelV4StreamPart, { type: 'finish' }>

function toReportedUsage(usage: FinishPart['usage']): ReportedTokenUsage | undefined {
  const inputTokens = usage.inputTokens.total
  const outputTokens = usage.outputTokens.total
  if (inputTokens === undefined && outputTokens === undefined) return undefined
  return {
    inputTokens,
    outputTokens,
    reasoningTokens: usage.outputTokens.reasoning,
    cachedInputTokens: usage.inputTokens.cacheRead,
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

type StreamTransformer = new (transformer: {
  transform(part: LanguageModelV4StreamPart, controller: { enqueue(part: LanguageModelV4StreamPart): void }): void
}) => unknown

export function withTokenUsageRecording(model: LanguageModelV4, target: TokenUsageTarget): LanguageModelV4 {
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: 'v4',
      wrapStream: async ({ doStream }) => {
        const result = await doStream()
        const Transform = (globalThis as typeof globalThis & { TransformStream: StreamTransformer }).TransformStream
        const stream = result.stream as typeof result.stream & { pipeThrough(transform: unknown): typeof result.stream }
        return {
          ...result,
          stream: stream.pipeThrough(
            new Transform({
              transform(part, controller) {
                if (part.type === 'finish') report(target, toReportedUsage(part.usage))
                controller.enqueue(part)
              },
            })
          ),
        }
      },
    },
  })
}
