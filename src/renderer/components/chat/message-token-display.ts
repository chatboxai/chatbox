import { isSuccessfulAssistantReply } from '@chatbox/core/session/message-success'
import type { Message } from '@shared/types'

function isPositiveTokenCount(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value > 0
}

export interface MessageTokenDisplay {
  totalTokens: number
  cachedInputTokens?: number
}

function isStoppedAssistantReply(message: Message): boolean {
  return (
    message.role === 'assistant' &&
    !message.generating &&
    message.finishReason === 'canceled' &&
    !message.error &&
    !message.errorCode
  )
}

export function getMessageTokenDisplay(message: Message): MessageTokenDisplay | null {
  if (!isSuccessfulAssistantReply(message) && !isStoppedAssistantReply(message)) return null

  // A provider-reported total is only presented as consumed after the stream
  // recorded an explicit completion signal. A stopped reply carries only the
  // usage its finished steps reported, so local estimates never look like
  // confirmed billing.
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
