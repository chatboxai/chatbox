import { describe, expect, it } from 'vitest'
import {
  AIProviderNoImplementedChatError,
  AIProviderNoImplementedPaintError,
  ApiError,
  BaseError,
  ChatboxAIAPIError,
  isContextLengthError,
  MESSAGE_ERROR_CODES,
  NetworkError,
  OCRError,
} from './errors'

describe('BaseError', () => {
  it('sets message and default code', () => {
    const error = new BaseError('base failure')

    expect(error.message).toBe('base failure')
    expect(error.code).toBe(1)
  })
})

describe('ApiError', () => {
  it('sets code, prefixes message, and stores responseBody', () => {
    const error = new ApiError('bad request', '{"error":"bad"}', 400, 'req-123')

    expect(error.code).toBe(10001)
    expect(error.message).toBe('API Error: bad request')
    expect(error.responseBody).toBe('{"error":"bad"}')
    expect(error.statusCode).toBe(400)
    expect(error.requestId).toBe('req-123')
  })

  it('keeps responseBody undefined when not provided', () => {
    const error = new ApiError('missing payload')

    expect(error.code).toBe(10001)
    expect(error.message).toBe('API Error: missing payload')
    expect(error.responseBody).toBeUndefined()
  })
})

describe('NetworkError', () => {
  it('sets code, prefixes message, and stores host', () => {
    const error = new NetworkError('connection timeout', 'api.example.com')

    expect(error.code).toBe(10002)
    expect(error.message).toBe('Network Error: connection timeout')
    expect(error.host).toBe('api.example.com')
  })
})

describe('AIProviderNoImplementedPaintError', () => {
  it('sets code and includes provider name in message', () => {
    const error = new AIProviderNoImplementedPaintError('OpenAI')

    expect(error.code).toBe(10003)
    expect(error.message).toContain('OpenAI')
    expect(error.message).toBe('Current AI Provider OpenAI Does Not Support Painting')
  })
})

describe('AIProviderNoImplementedChatError', () => {
  it('sets code and includes provider name in message', () => {
    const error = new AIProviderNoImplementedChatError('OpenAI')

    expect(error.code).toBe(10005)
    expect(error.message).toContain('OpenAI')
    expect(error.message).toBe('Current AI Provider OpenAI Does Not Support Chat Completions API')
  })
})

describe('OCRError', () => {
  it('sets code, stores ocrProvider and cause error', () => {
    const cause = new Error('OCR engine crashed')
    const error = new OCRError('tesseract', cause)

    expect(error.code).toBe(10006)
    expect(error.ocrProvider).toBe('tesseract')
    expect(error.cause).toBe(cause)
    expect(error.message).toBe('OCR Error (tesseract): OCR engine crashed')
  })
})

describe('ChatboxAIAPIError', () => {
  it('constructor sets detail and code from detail', () => {
    const detail = {
      name: 'custom_error',
      code: 29999,
      i18nKey: 'custom.i18n.key',
    }
    const error = new ChatboxAIAPIError('service failed', detail, 'req-123')

    expect(error.message).toBe('service failed')
    expect(error.detail).toEqual(detail)
    expect(error.code).toBe(29999)
    expect(error.requestId).toBe('req-123')
  })

  it('fromCodeName returns ChatboxAIAPIError for known codename', () => {
    const error = ChatboxAIAPIError.fromCodeName('quota exceeded', 'token_quota_exhausted', 'req-123')

    expect(error).toBeInstanceOf(ChatboxAIAPIError)
    expect(error?.message).toBe('quota exceeded')
    expect(error?.code).toBe(10004)
    expect(error?.detail.name).toBe('token_quota_exhausted')
    expect(error?.requestId).toBe('req-123')
  })

  it('maps quota codenames to distinct client error codes', () => {
    const freeError = ChatboxAIAPIError.fromCodeName('daily quota exhausted', 'free_token_quota_exhausted')
    const error = ChatboxAIAPIError.fromCodeName(
      'reward quota available',
      'free_agent_mode_token_quota_exhausted',
      'req-agent-reward'
    )

    expect(freeError?.code).toBe(20039)
    expect(freeError?.detail.name).toBe('free_token_quota_exhausted')
    expect(error).toBeInstanceOf(ChatboxAIAPIError)
    expect(error?.code).toBe(20040)
    expect(error?.detail.name).toBe('free_agent_mode_token_quota_exhausted')
    expect(error?.requestId).toBe('req-agent-reward')
  })

  it.each(['deepseek_api_key_required', 'deepseek_parser_api_key_required'])(
    '%s points to the DeepSeek model provider settings',
    (name) => {
      const { i18nKey } = ChatboxAIAPIError.codeNameMap[name]
      expect(i18nKey).toContain('<OpenDeepSeekProviderSettingButton>')
      expect(i18nKey).not.toMatch(/enter your API key/)
    }
  )

  it('fromCodeName returns null for unknown codename', () => {
    const error = ChatboxAIAPIError.fromCodeName('failed', 'not_a_real_codename')

    expect(error).toBeNull()
  })

  it('fromCodeName returns null for empty codename', () => {
    const error = ChatboxAIAPIError.fromCodeName('failed', '')

    expect(error).toBeNull()
  })

  it.each([
    [10004, 'token_quota_exhausted'],
    [20039, 'free_token_quota_exhausted'],
    [20040, 'free_agent_mode_token_quota_exhausted'],
    [20036, 'searxng_base_url_required'],
    [20048, 'deepseek_api_key_required'],
    [20050, 'deepseek_parser_api_key_required'],
    [20051, 'deepseek_insufficient_balance'],
    [20052, 'deepseek_parser_file_too_large'],
    [20049, 'image_points_insufficient'],
    [20053, 'firecrawl_api_key_required'],
    [MESSAGE_ERROR_CODES.FILE_PREPROCESS_FAILED, 'file_preprocess_failed'],
    [MESSAGE_ERROR_CODES.FILE_STORAGE_QUOTA_EXCEEDED, 'file_storage_quota_exceeded'],
    [MESSAGE_ERROR_CODES.EMPTY_ATTACHMENT_CONTENT, 'empty_attachment_content'],
    [20046, 'chatbox_ai_parser_license_key_required'],
  ] as const)('getDetail maps client error code %s to %s', (code, name) => {
    const detail = ChatboxAIAPIError.getDetail(code)

    expect(detail).not.toBeNull()
    expect(detail?.name).toBe(name)
    expect(detail?.code).toBe(code)
    expect(typeof detail?.i18nKey).toBe('string')
  })

  it('getDetail returns null for unknown code', () => {
    const detail = ChatboxAIAPIError.getDetail(99999)

    expect(detail).toBeNull()
  })

  it('getDetail returns null for 0 or falsy code', () => {
    expect(ChatboxAIAPIError.getDetail(0)).toBeNull()
    expect(ChatboxAIAPIError.getDetail(Number.NaN)).toBeNull()
  })

  it('keeps every persisted message error code unique', () => {
    const codes = Object.values(MESSAGE_ERROR_CODES)
    expect(new Set(codes).size).toBe(codes.length)
  })
})

describe('Error inheritance', () => {
  it('all exported errors are instanceof Error and BaseError', () => {
    const chatboxDetail = ChatboxAIAPIError.getDetail(10004)
    expect(chatboxDetail).not.toBeNull()

    const errors = [
      new BaseError('base'),
      new ApiError('api'),
      new NetworkError('network', 'example.com'),
      new AIProviderNoImplementedPaintError('ProviderA'),
      new AIProviderNoImplementedChatError('ProviderB'),
      new OCRError('ocr-provider', new Error('ocr failed')),
      new ChatboxAIAPIError('chatbox', chatboxDetail!),
    ]

    for (const error of errors) {
      expect(error).toBeInstanceOf(Error)
      expect(error).toBeInstanceOf(BaseError)
    }
  })
})

describe('isContextLengthError', () => {
  it.each([
    'context_length_exceeded',
    'Invalid request: Your request exceeded model token limit: 262144 (requested: 280680)',
    'The prompt exceeds the token limit of 8192.',
    'Prompt tokens exceed the model limit',
    'Prompt too long',
    'prompt token count of 65600 exceeds the limit of 64000',
    "The total number of tokens (14000) exceeds the model's max tokens limit",
    "This model's maximum context length is 8192 tokens. However, your messages resulted in 9100 tokens.",
    'prompt is too long: 210000 tokens > 200000 maximum',
    'The input token count (1200000) exceeds the maximum number of tokens allowed (1048576). Input token limit',
    'Requested tokens exceed context window limit',
    'Error: no user query found in messages',
  ])('recognizes %s', (text) => {
    expect(isContextLengthError(text)).toBe(true)
  })

  it.each([
    undefined,
    null,
    '',
    '401 Unauthorized: invalid api key',
    'Rate limit reached for requests',
    'max_tokens exceeds the maximum context length for output',
    'The output token limit was exceeded',
    'Daily token limit exceeded',
    'Rate limit exceeded for input tokens',
    'Rate limit exceeded for prompt tokens',
    'The prompt exceeds the token limit for this billing period',
    'You have exceeded your daily limit of 100000 prompt tokens',
    'The requested output length exceeds the maximum allowed tokens. Please shorten your prompt.',
    'Your request exceeded model token limit: 10000 tokens per minute',
    'Prompt tokens exceed the model limit: 每日额度用尽',
    '余额不足，输入 token 已超限',
    'Prompt tokens exceed the model limit of 10000 tokens per minute',
    'Your request exceeded model token limit (TPM)',
    'Quota exceeded for input tokens',
    'Your request exceeded the model output token limit',
    'The prompt exceeds the token limit for output',
    'The prompt exceeds the file size limit',
    'The request exceeds the token limit for this billing period',
    'context deadline exceeded',
    'upstream request timed out: context deadline exceeded',
    'fetch failed',
  ])('rejects %s', (text) => {
    expect(isContextLengthError(text)).toBe(false)
  })
})
