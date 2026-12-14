import { describe, expect, it } from 'vitest'
import type { Message } from '../types'
import { MESSAGE_ERROR_CODES } from './errors'
import { classifyMessageError } from './message-error-kind'

const failed = (overrides: Partial<Message>): Message => ({
  id: 'm',
  role: 'assistant',
  contentParts: [],
  ...overrides,
})

describe('classifyMessageError', () => {
  it.each([
    [{ errorCode: MESSAGE_ERROR_CODES.CHATBOX_AI_QUOTA_EXHAUSTED }, 'quota'],
    [{ errorCode: MESSAGE_ERROR_CODES.CHATBOX_AI_FREE_OCR_QUOTA_EXHAUSTED }, 'quota-ocr-free'],
    [
      {
        errorCode: MESSAGE_ERROR_CODES.FILE_PREPROCESS_FAILED,
        errorExtra: { causeErrorCode: MESSAGE_ERROR_CODES.CHATBOX_AI_QUOTA_EXHAUSTED },
      },
      'quota-ocr',
    ],
    [{ errorCode: MESSAGE_ERROR_CODES.CHATBOX_AI_FREE_AGENT_MODE_QUOTA_EXHAUSTED }, 'agent-mode-reward'],
    [{ error: 'OCR Error: provider failed' }, 'ocr-failed'],
    [{ errorCode: 10001 }, 'api'],
    [{ error: 'Network Error: offline' }, 'network'],
    [{ errorCode: 10003 }, 'paint-not-supported'],
    [{ errorCode: MESSAGE_ERROR_CODES.MODEL_PROVIDER_NOT_FOUND }, 'provider-missing'],
    [{ error: 'something else' }, 'unknown'],
  ] as const)('classifies %o as %s', (overrides, kind) => {
    expect(classifyMessageError(failed(overrides as Partial<Message>), '')).toBe(kind)
  })

  it('treats a preprocessing failure without a quota cause as a generic Chatbox error', () => {
    expect(classifyMessageError(failed({ errorCode: MESSAGE_ERROR_CODES.FILE_PREPROCESS_FAILED }), '')).toBe(
      'known-chatbox-api'
    )
  })

  it('checks the readable detail text for context-length failures', () => {
    expect(classifyMessageError(failed({ error: 'API Error' }), 'maximum context length exceeded')).toBe(
      'context-limit'
    )
  })
})
