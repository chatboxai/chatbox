import { v4 as uuidv4 } from 'uuid'

type JsonRecord = Record<string, unknown>

interface ByteTransformController {
  enqueue(chunk: Uint8Array): void
}

interface ByteTransformer {
  transform(chunk: Uint8Array, controller: ByteTransformController): void
  flush(controller: ByteTransformController): void
}

type TransformStreamConstructor = new (transformer: ByteTransformer) => unknown

interface PipeableBody {
  pipeThrough(transform: unknown): unknown
}

interface OllamaToolCall {
  id?: string
  function: { index?: number; name: string; arguments: unknown }
}

interface OllamaMessage {
  role: string
  content: string
  thinking?: string
  images?: string[]
  tool_calls?: OllamaToolCall[]
  tool_name?: string
  tool_call_id?: string
}

interface OllamaChatResponse {
  model?: string
  created_at?: string
  message?: { role?: string; content?: string; thinking?: string; tool_calls?: OllamaToolCall[] }
  done?: boolean
  done_reason?: string
  prompt_eval_count?: number
  eval_count?: number
  error?: string
}

export interface OllamaNativeChatOptions {
  contextWindow?: number
}

class UnsupportedRequestError extends Error {}

function isRecord(value: unknown): value is JsonRecord {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function getRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input
  if (typeof Request !== 'undefined' && input instanceof Request) return input.url
  return input.toString()
}

const OPENAI_CHAT_PATH = '/v1/chat/completions'

function toNativeChatUrl(input: RequestInfo | URL): string | undefined {
  const url = getRequestUrl(input)
  const suffixStart = url.search(/[?#]/)
  const base = (suffixStart === -1 ? url : url.slice(0, suffixStart)).replace(/\/+$/, '')
  if (!base.endsWith(OPENAI_CHAT_PATH)) return undefined
  return `${base.slice(0, -OPENAI_CHAT_PATH.length)}/api/chat${suffixStart === -1 ? '' : url.slice(suffixStart)}`
}

function toNativeToolCalls(toolCalls: unknown): OllamaToolCall[] | undefined {
  if (toolCalls === undefined || toolCalls === null) return undefined
  if (!Array.isArray(toolCalls)) throw new UnsupportedRequestError('tool_calls')
  return toolCalls.map((toolCall) => {
    if (!isRecord(toolCall) || !isRecord(toolCall.function) || typeof toolCall.function.name !== 'string') {
      throw new UnsupportedRequestError('tool_call')
    }
    const rawArguments = toolCall.function.arguments
    let parsedArguments: unknown = rawArguments ?? {}
    if (typeof rawArguments === 'string') {
      try {
        parsedArguments = rawArguments.trim() ? JSON.parse(rawArguments) : {}
      } catch {
        throw new UnsupportedRequestError('tool_call arguments')
      }
    }
    return {
      ...(optionalString(toolCall.id) ? { id: toolCall.id as string } : {}),
      function: { name: toolCall.function.name, arguments: parsedArguments },
    }
  })
}

function toImageData(part: JsonRecord): string {
  const imageUrl = part.image_url
  const url = isRecord(imageUrl) ? imageUrl.url : imageUrl
  if (typeof url !== 'string') throw new UnsupportedRequestError('image_url')
  const match = /^data:[^,]*;base64,(.*)$/s.exec(url)
  if (!match) throw new UnsupportedRequestError('image_url')
  return match[1]
}

function findToolName(messages: JsonRecord[], toolCallId: string): string | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const toolCalls = messages[index].tool_calls
    if (!Array.isArray(toolCalls)) continue
    for (const toolCall of toolCalls) {
      if (isRecord(toolCall) && toolCall.id === toolCallId && isRecord(toolCall.function)) {
        return optionalString(toolCall.function.name)
      }
    }
  }
  return undefined
}

function toNativeMessages(messages: unknown): OllamaMessage[] {
  if (!Array.isArray(messages) || !messages.every(isRecord)) throw new UnsupportedRequestError('messages')
  const result: OllamaMessage[] = []
  for (const message of messages) {
    const role = message.role
    if (typeof role !== 'string') throw new UnsupportedRequestError('role')
    const isTool = role.toLowerCase() === 'tool'
    const toolCallId = optionalString(message.tool_call_id)
    const toolName = isTool
      ? (optionalString(message.name) ?? (toolCallId ? findToolName(messages, toolCallId) : undefined))
      : undefined
    const thinking = optionalString(message.reasoning) ?? optionalString(message.reasoning_content)
    const toolCalls = toNativeToolCalls(message.tool_calls)
    const reference = {
      ...(toolName ? { tool_name: toolName } : {}),
      ...(toolCallId ? { tool_call_id: toolCallId } : {}),
    }
    const content = Array.isArray(message.content) && message.content.length === 0 && toolCalls ? '' : message.content

    if (typeof content === 'string' || content === null || content === undefined) {
      if (content == null && !toolCalls) throw new UnsupportedRequestError('content')
      result.push({
        role,
        content: content ?? '',
        ...(thinking ? { thinking } : {}),
        ...(toolCalls ? { tool_calls: toolCalls } : {}),
        ...reference,
      })
      continue
    }
    if (!Array.isArray(content)) throw new UnsupportedRequestError('content')

    const parts: OllamaMessage[] = content.map((part) => {
      if (!isRecord(part)) throw new UnsupportedRequestError('content part')
      if (part.type === 'text' && typeof part.text === 'string') return { role, content: part.text }
      if (part.type === 'image_url') return { role, content: '', images: [toImageData(part)] }
      throw new UnsupportedRequestError('content part')
    })
    if (isTool && !parts.some((part) => part.images)) {
      result.push({ role, content: parts.map((part) => part.content).join(''), ...reference })
    } else {
      result.push(...parts.map((part) => (isTool ? { ...part, ...reference } : part)))
    }
    const last = result[result.length - 1]
    if (toolCalls && last) {
      Object.assign(last, { tool_calls: toolCalls, ...reference, ...(thinking ? { thinking } : {}) })
    }
  }
  return result
}

function toNativeThink(body: JsonRecord): boolean | string | undefined {
  const effort =
    (isRecord(body.reasoning) ? optionalString(body.reasoning.effort) : undefined) ??
    optionalString(body.reasoning_effort)
  switch (effort) {
    case undefined:
      return undefined
    case 'none':
      return false
    case 'minimal':
      return 'low'
    case 'xhigh':
    case 'ultra':
      return 'max'
    default:
      return effort
  }
}

function toNativeFormat(responseFormat: unknown): unknown {
  if (!isRecord(responseFormat) || typeof responseFormat.type !== 'string') return undefined
  const type = responseFormat.type.trim().toLowerCase()
  if (type === 'json_object') return 'json'
  if (type === 'json_schema' && isRecord(responseFormat.json_schema)) return responseFormat.json_schema.schema
  return undefined
}

function toNativeOptions(body: JsonRecord, contextWindow: number | undefined): JsonRecord {
  const options: JsonRecord = {}
  if (contextWindow && contextWindow > 0) options.num_ctx = contextWindow
  if (typeof body.stop === 'string') options.stop = [body.stop]
  else if (Array.isArray(body.stop)) options.stop = body.stop.filter((value) => typeof value === 'string')
  const numeric: [string, string][] = [
    ['max_tokens', 'num_predict'],
    ['temperature', 'temperature'],
    ['top_p', 'top_p'],
    ['seed', 'seed'],
    ['frequency_penalty', 'frequency_penalty'],
    ['presence_penalty', 'presence_penalty'],
  ]
  for (const [from, to] of numeric) {
    if (typeof body[from] === 'number') options[to] = body[from]
  }
  return options
}

export function toOllamaNativeChatRequest(body: JsonRecord, options: OllamaNativeChatOptions = {}): JsonRecord {
  const think = toNativeThink(body)
  const format = toNativeFormat(body.response_format)
  return {
    model: body.model,
    messages: toNativeMessages(body.messages),
    stream: body.stream === true,
    options: toNativeOptions(body, options.contextWindow),
    ...(Array.isArray(body.tools) && body.tools.length > 0 ? { tools: body.tools } : {}),
    ...(think !== undefined ? { think } : {}),
    ...(format !== undefined ? { format } : {}),
    ...(body.keep_alive !== undefined ? { keep_alive: body.keep_alive } : {}),
  }
}

function toCreated(createdAt: string | undefined): number {
  const time = createdAt ? Date.parse(createdAt) : Number.NaN
  return Math.floor((Number.isNaN(time) ? Date.now() : time) / 1000)
}

function toOpenAIToolCalls(toolCalls: OllamaToolCall[] | undefined, startIndex: number) {
  return (toolCalls ?? []).map((toolCall, offset) => ({
    index: startIndex + offset,
    id: toolCall.id || `call_${uuidv4()}`,
    type: 'function',
    function: { name: toolCall.function.name, arguments: JSON.stringify(toolCall.function.arguments ?? {}) },
  }))
}

function toUsage(response: OllamaChatResponse) {
  const promptTokens = response.prompt_eval_count ?? 0
  const completionTokens = response.eval_count ?? 0
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
  }
}

function toFinishReason(response: OllamaChatResponse, toolCallSent: boolean): string {
  const reason = response.done_reason || 'stop'
  return reason === 'stop' && toolCallSent ? 'tool_calls' : reason
}

function toChatCompletion(id: string, response: OllamaChatResponse) {
  const toolCalls = toOpenAIToolCalls(response.message?.tool_calls, 0)
  return {
    id,
    object: 'chat.completion',
    created: toCreated(response.created_at),
    model: response.model,
    choices: [
      {
        index: 0,
        message: {
          role: response.message?.role ?? 'assistant',
          content: response.message?.content ?? '',
          ...(response.message?.thinking ? { reasoning: response.message.thinking } : {}),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: toFinishReason(response, toolCalls.length > 0),
      },
    ],
    usage: toUsage(response),
  }
}

function getTransformStreamConstructor(): TransformStreamConstructor | undefined {
  return (globalThis as typeof globalThis & { TransformStream?: TransformStreamConstructor }).TransformStream
}

function getPipeableBody(response: Response): PipeableBody | undefined {
  const body = (response as Response & { body?: unknown }).body
  return body && typeof body === 'object' && 'pipeThrough' in body && typeof body.pipeThrough === 'function'
    ? (body as PipeableBody)
    : undefined
}

function createSseTranslator(id: string, TransformStreamImpl: TransformStreamConstructor) {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let buffer = ''
  let created: number | undefined
  let roleSent = false
  let toolCallCount = 0
  let finished = false

  const frame = (value: unknown) => encoder.encode(`data: ${JSON.stringify(value)}\n\n`)
  const chunk = (response: OllamaChatResponse, delta: JsonRecord, finishReason: string | null = null) => ({
    id,
    object: 'chat.completion.chunk',
    created,
    model: response.model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })

  const translateLine = (line: string, controller: ByteTransformController) => {
    if (finished || !line.trim()) return
    const response = JSON.parse(line) as OllamaChatResponse
    if (typeof response.error === 'string') {
      controller.enqueue(frame({ error: { message: response.error } }))
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      finished = true
      return
    }
    created ??= toCreated(response.created_at)
    const message = response.message ?? {}
    const role = roleSent ? {} : { role: 'assistant' }
    const toolCalls = toOpenAIToolCalls(message.tool_calls, toolCallCount)
    toolCallCount += toolCalls.length
    const hasOutput = !!message.content || toolCalls.length > 0
    if (message.thinking) {
      controller.enqueue(frame(chunk(response, { ...role, reasoning: message.thinking })))
      roleSent = true
    }
    if (hasOutput || !roleSent) {
      controller.enqueue(
        frame(
          chunk(response, {
            ...(roleSent ? {} : { role: 'assistant' }),
            content: message.content ?? '',
            ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
          })
        )
      )
      roleSent = true
    }
    if (response.done) {
      controller.enqueue(
        frame({ ...chunk(response, {}, toFinishReason(response, toolCallCount > 0)), usage: toUsage(response) })
      )
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      finished = true
    }
  }

  return new TransformStreamImpl({
    transform(bytes, controller) {
      buffer += decoder.decode(bytes, { stream: true })
      let newline = buffer.indexOf('\n')
      while (newline !== -1) {
        translateLine(buffer.slice(0, newline), controller)
        buffer = buffer.slice(newline + 1)
        newline = buffer.indexOf('\n')
      }
    },
    flush(controller) {
      buffer += decoder.decode()
      translateLine(buffer, controller)
      buffer = ''
    },
  })
}

function readErrorMessage(text: string): string {
  try {
    const value: unknown = JSON.parse(text)
    return isRecord(value) && typeof value.error === 'string' ? value.error : text
  } catch {
    return text
  }
}

function toOpenAIErrorResponse(message: string, status: number, statusText?: string): Response {
  return new Response(JSON.stringify({ error: { message, type: 'api_error' } }), {
    status,
    statusText,
    headers: { 'content-type': 'application/json' },
  })
}

export function createOllamaNativeChatFetch(
  fetchFunction: typeof globalThis.fetch,
  options: OllamaNativeChatOptions = {}
): typeof globalThis.fetch {
  return async (input, init) => {
    if (typeof init?.body !== 'string') return fetchFunction(input, init)
    let nativeUrl: string | undefined
    let nativeBody: JsonRecord
    const TransformStreamImpl = getTransformStreamConstructor()
    try {
      nativeUrl = toNativeChatUrl(input)
      const body: unknown = JSON.parse(init.body)
      if (!nativeUrl || !isRecord(body) || (body.stream === true && !TransformStreamImpl)) {
        return fetchFunction(input, init)
      }
      nativeBody = toOllamaNativeChatRequest(body, options)
    } catch (error) {
      if (error instanceof UnsupportedRequestError || error instanceof SyntaxError) return fetchFunction(input, init)
      throw error
    }

    const response = await fetchFunction(nativeUrl, { ...init, body: JSON.stringify(nativeBody) })
    if (!response.ok) {
      return toOpenAIErrorResponse(readErrorMessage(await response.text()), response.status, response.statusText)
    }
    const id = `chatcmpl-${uuidv4()}`
    if (!nativeBody.stream) {
      const value = (await response.json()) as OllamaChatResponse
      if (typeof value.error === 'string') return toOpenAIErrorResponse(value.error, 500)
      return new Response(JSON.stringify(toChatCompletion(id, value)), {
        status: response.status,
        statusText: response.statusText,
        headers: { 'content-type': 'application/json' },
      })
    }
    const body = getPipeableBody(response)
    if (!body || !TransformStreamImpl) return toOpenAIErrorResponse('Ollama returned no response stream', 502)
    return new Response(body.pipeThrough(createSseTranslator(id, TransformStreamImpl)) as never, {
      status: response.status,
      statusText: response.statusText,
      headers: { 'content-type': 'text/event-stream' },
    })
  }
}
