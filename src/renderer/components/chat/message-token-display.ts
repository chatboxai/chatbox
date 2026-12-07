import { isSuccessfulAssistantReply } from '@chatbox/core/session/message-success'
import type { Message } from '@shared/types'

function isPositiveTokenCount(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value > 0
}

export interface MessageTokenDisplay {
  totalTokens: number
  cachedInputTokens?: number
}

export function getMessageTokenDisplay(message: Message): MessageTokenDisplay | null {
  if (!isSuccessfulAssistantReply(message)) return null

  // A provider-reported total is only presented as consumed after the stream
  // recorded an explicit completion signal. This keeps partial/canceled streams
  // and local estimates from looking like confirmed billing.
  const totalTokens = message.usage?.totalTokens
  if (message.finishReason && isPositiveTokenCount(totalTokens)) {
    const cachedInputTokens = message.usage?.cachedInputTokens
    return {
      totalTokens,
      ...(isPositiveTokenCount(cachedInputTokens) ? { cachedInputTokens } : {}),
    }
  }

  return null
}

/**
 * Average generation speed, in output tokens per second.
 *
 * `generationDuration` is the wall-clock time of the whole run (prefill + decode + tools),
 * so the time spent waiting for the first token is subtracted to approximate decode time.
 * Providers that never report output tokens (or older messages without timing) return
 * `undefined` rather than a made-up number.
 */
export function getMessageTokensPerSecond(message: Message): number | undefined {
  if (!isSuccessfulAssistantReply(message)) return undefined

  const outputTokens = message.usage?.outputTokens ?? message.tokenCount
  if (!isPositiveTokenCount(outputTokens)) return undefined

  const totalDuration = isPositiveTokenCount(message.generationDuration)
    ? message.generationDuration
    : isPositiveTokenCount(message.updatedAt) &&
        isPositiveTokenCount(message.timestamp) &&
        message.updatedAt > message.timestamp
      ? message.updatedAt - message.timestamp
      : undefined
  if (!totalDuration) return undefined

  const decodeDuration = totalDuration - (message.firstTokenLatency ?? 0)
  // Non-streaming replies expose a single chunk, so "time to first token" is the whole
  // run. Fall back to the total duration instead of hiding the metric.
  const effectiveDuration = decodeDuration > 0 ? decodeDuration : totalDuration

  return outputTokens / (effectiveDuration / 1000)
}
