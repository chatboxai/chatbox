import type { Message } from '../types'
import { ChatboxAIAPIError, isContextLengthError, MESSAGE_ERROR_CODES } from './errors'

/** Error codes persisted by provider requests (`ApiError`, `NetworkError`, `AIProviderNoImplementedPaintError`). */
const API_ERROR_CODE = 10001
const NETWORK_ERROR_CODE = 10002
const PAINT_NOT_SUPPORTED_ERROR_CODE = 10003

export type MessageErrorKind =
  | 'quota'
  | 'quota-free'
  | 'quota-ocr'
  | 'quota-ocr-free'
  | 'agent-mode-reward'
  | 'context-limit'
  | 'ocr-failed'
  | 'api'
  | 'network'
  | 'paint-not-supported'
  | 'provider-missing'
  | 'known-chatbox-api'
  | 'unknown'

function quotaKind(message: Message): MessageErrorKind | undefined {
  switch (message.errorCode) {
    case MESSAGE_ERROR_CODES.CHATBOX_AI_QUOTA_EXHAUSTED:
      return 'quota'
    case MESSAGE_ERROR_CODES.CHATBOX_AI_FREE_QUOTA_EXHAUSTED:
      return 'quota-free'
    case MESSAGE_ERROR_CODES.CHATBOX_AI_OCR_QUOTA_EXHAUSTED:
      return 'quota-ocr'
    case MESSAGE_ERROR_CODES.CHATBOX_AI_FREE_OCR_QUOTA_EXHAUSTED:
      return 'quota-ocr-free'
    /**
     * Older builds may have persisted OCR quota errors with codes already owned by file preprocessing. The cause
     * code is the stable discriminator; file errors do not carry it and continue through the generic path.
     */
    case MESSAGE_ERROR_CODES.FILE_PREPROCESS_FAILED:
      return message.errorExtra?.causeErrorCode === MESSAGE_ERROR_CODES.CHATBOX_AI_QUOTA_EXHAUSTED
        ? 'quota-ocr'
        : undefined
    case MESSAGE_ERROR_CODES.FILE_STORAGE_QUOTA_EXCEEDED:
      return message.errorExtra?.causeErrorCode === MESSAGE_ERROR_CODES.CHATBOX_AI_FREE_QUOTA_EXHAUSTED
        ? 'quota-ocr-free'
        : undefined
  }
  return undefined
}

/**
 * Classifies a failed message for display. Every host renders the same kinds in the same priority order;
 * `detailText` is the host's readable error text, also checked for context-length failures.
 */
export function classifyMessageError(message: Message, detailText: string): MessageErrorKind {
  const quota = quotaKind(message)
  if (quota) return quota
  if (message.errorCode === MESSAGE_ERROR_CODES.CHATBOX_AI_FREE_AGENT_MODE_QUOTA_EXHAUSTED) return 'agent-mode-reward'
  if (isContextLengthError(message.error) || isContextLengthError(detailText)) return 'context-limit'
  if (message.errorCode === MESSAGE_ERROR_CODES.OCR_FAILED || message.error?.startsWith('OCR Error'))
    return 'ocr-failed'
  if (message.errorCode === API_ERROR_CODE || message.error?.startsWith('API Error')) return 'api'
  if (message.errorCode === NETWORK_ERROR_CODE || message.error?.startsWith('Network Error')) return 'network'
  if (message.errorCode === PAINT_NOT_SUPPORTED_ERROR_CODE) return 'paint-not-supported'
  if (message.errorCode === MESSAGE_ERROR_CODES.MODEL_PROVIDER_NOT_FOUND) return 'provider-missing'
  if (message.errorCode && ChatboxAIAPIError.getDetail(message.errorCode)) return 'known-chatbox-api'
  return 'unknown'
}
