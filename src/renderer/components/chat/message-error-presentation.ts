import { classifyMessageError, type MessageErrorKind } from '@shared/models/message-error-kind'
import type { ChatboxAIPlanType, Message } from '@shared/types'

export type QuotaCardKind =
  | 'quota-exhausted'
  | 'free-quota-exhausted'
  | 'ocr-quota-exhausted'
  | 'free-ocr-quota-exhausted'

export type QuotaCardAction = 'upgrade-plan' | 'buy-expansion-pack'

type MessageErrorDetails = {
  errorMessage: string
  requestId?: string
}

export type MessageErrorPresentation = MessageErrorDetails &
  (
    | {
        kind: 'quota'
        cardKind: QuotaCardKind
        action: QuotaCardAction
      }
    | { kind: 'agent-mode-reward' }
    | { kind: 'context-limit' }
    | { kind: 'ocr-failed'; provider: string }
    | { kind: 'api'; providerId?: string; httpStatusCode?: number }
    | { kind: 'network'; host: string; providerId?: string }
    | { kind: 'paint-not-supported'; providerId?: string }
    | { kind: 'provider-missing' }
    | { kind: 'known-chatbox-api'; errorCode: number }
    | { kind: 'unknown' }
  )

function isHtmlContent(text: string): boolean {
  const trimmed = text.trimStart().toLowerCase()
  return trimmed.startsWith('<!doctype') || trimmed.startsWith('<html')
}

function resolveErrorMessage(msg: Message): string {
  if (!msg.errorExtra?.responseBody) return msg.error || ''

  const body = String(msg.errorExtra.responseBody)
  if (isHtmlContent(body)) {
    return msg.error || 'The server returned an error page. Please try again later.'
  }
  try {
    return JSON.stringify(JSON.parse(body), null, 2)
  } catch {
    return body
  }
}

export function resolveRequestId(msg: Pick<Message, 'errorExtra'>): string | undefined {
  const requestId = msg.errorExtra?.requestId
  if (typeof requestId !== 'string' || requestId.length === 0) return undefined

  const uniqueRequestIds = [
    ...new Set(
      requestId
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
    ),
  ]
  return uniqueRequestIds.length > 0 ? uniqueRequestIds.join(', ') : undefined
}

function resolveHttpStatusCode(msg: Message): number | undefined {
  const extraCode = msg.errorExtra?.httpStatusCode
  if (typeof extraCode === 'number' && extraCode >= 400) return extraCode

  const match = msg.error?.match(/Status Code (\d{3})/)
  return match ? Number.parseInt(match[1], 10) : undefined
}

const QUOTA_CARD_KINDS: Partial<Record<MessageErrorKind, QuotaCardKind>> = {
  quota: 'quota-exhausted',
  'quota-free': 'free-quota-exhausted',
  'quota-ocr': 'ocr-quota-exhausted',
  'quota-ocr-free': 'free-ocr-quota-exhausted',
}

export function resolveQuotaCardAction(cardKind: QuotaCardKind, licensePlan?: ChatboxAIPlanType): QuotaCardAction {
  const freeQuota = cardKind === 'free-quota-exhausted' || cardKind === 'free-ocr-quota-exhausted'
  return licensePlan === 'pro_plus' && !freeQuota ? 'buy-expansion-pack' : 'upgrade-plan'
}

export function resolveMessageErrorPresentation(
  msg: Message,
  options: { licensePlan?: ChatboxAIPlanType } = {}
): MessageErrorPresentation {
  const details = {
    errorMessage: resolveErrorMessage(msg),
    requestId: resolveRequestId(msg),
  }
  const kind = classifyMessageError(msg, details.errorMessage)
  const cardKind = QUOTA_CARD_KINDS[kind]
  if (cardKind) {
    return {
      ...details,
      kind: 'quota',
      cardKind,
      action: resolveQuotaCardAction(cardKind, options.licensePlan),
    }
  }
  switch (kind) {
    case 'agent-mode-reward':
      return { ...details, kind: 'agent-mode-reward' }
    case 'context-limit':
      return { ...details, kind: 'context-limit' }
    case 'ocr-failed': {
      const provider = msg.errorExtra?.aiProvider
      return { ...details, kind: 'ocr-failed', provider: typeof provider === 'string' ? provider : 'AI Provider' }
    }
    case 'api':
      return { ...details, kind: 'api', providerId: msg.aiProvider, httpStatusCode: resolveHttpStatusCode(msg) }
    case 'network': {
      const host = msg.errorExtra?.host
      return {
        ...details,
        kind: 'network',
        host: typeof host === 'string' ? host : 'AI Provider',
        providerId: msg.aiProvider,
      }
    }
    case 'paint-not-supported':
      return { ...details, kind: 'paint-not-supported', providerId: msg.aiProvider }
    case 'provider-missing':
      return { ...details, kind: 'provider-missing' }
    case 'known-chatbox-api':
      return { ...details, kind: 'known-chatbox-api', errorCode: msg.errorCode ?? 0 }
    default:
      return { ...details, kind: 'unknown' }
  }
}
