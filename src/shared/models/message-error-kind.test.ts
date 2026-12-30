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

  it('recognizes a model token limit in an HTTP error response', () => {
    const detail = JSON.stringify({
      error: { type: 'invalid_request_error', message: 'Your request exceeded model token limit: 128000' },
    })
    expect(classifyMessageError(failed({ errorCode: 10001, error: 'API Error: Status Code 400' }), detail)).toBe(
      'context-limit'
    )
  })

  it.each([
    'Rate limit exceeded for input tokens',
    'Rate limit exceeded for prompt tokens',
    'The prompt exceeds the token limit for this billing period',
    'You have exceeded your daily limit of 100000 prompt tokens',
    'The requested output length exceeds the maximum allowed tokens. Please shorten your prompt.',
    'context deadline exceeded',
  ])('keeps %s in the API error category', (detail) => {
    expect(classifyMessageError(failed({ errorCode: 10001 }), detail)).toBe('api')
  })

  it('checks the readable detail text for context-length failures', () => {
    expect(classifyMessageError(failed({ error: 'API Error' }), 'maximum context length exceeded')).toBe(
      'context-limit'
    )
  })
})
