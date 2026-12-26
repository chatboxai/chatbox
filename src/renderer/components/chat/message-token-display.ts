import { isSuccessfulAssistantReply } from '@chatbox/core/session/message-success'
import { estimateMessageCost, formatCostUsd, isLocalProvider } from '@shared/models/message-cost'
import type { Message } from '@shared/types'

function isPositiveTokenCount(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value > 0
}

export interface MessageTokenDisplay {
  totalTokens: number
  cachedInputTokens?: number
}

export interface MessageCostDisplay {
  costUsd: number
  /** True when the value is an estimate, false when the provider reported the exact cost. */
  estimated: boolean
  label: string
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

/**
 * Resolves the cost to show for a finished assistant message. The exact value
 * comes from provider usage accounting (OpenRouter); otherwise a registry-based
 * estimate is shown. Local providers (Ollama, LM Studio) have no cost.
 */
export function getMessageCostDisplay(message: Message): MessageCostDisplay | null {
  if (!isSuccessfulAssistantReply(message) && !isStoppedAssistantReply(message)) return null
  if (message.finishReason === 'canceled' && !message.usage) return null

  const exact = message.usage?.costUsd
  if (exact !== undefined && Number.isFinite(exact) && exact >= 0) {
    return { costUsd: exact, estimated: false, label: formatCostUsd(exact) }
  }

  const estimated = estimateMessageCost(message.aiProvider, message.modelId, message.usage)
  if (estimated !== undefined) {
    return { costUsd: estimated, estimated: true, label: `~${formatCostUsd(estimated)}` }
  }

  // Local providers are free — signal that without a chip.
  if (isLocalProvider(message.aiProvider)) return null
  return null
}

/** Formats a session total for the header; returns null when there is nothing to show. */
export function getSessionCostDisplay(totalCostUsd: number | undefined): string | null {
  if (totalCostUsd === undefined || !Number.isFinite(totalCostUsd) || totalCostUsd <= 0) return null
  return formatCostUsd(totalCostUsd)
}
