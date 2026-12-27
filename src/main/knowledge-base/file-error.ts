import { ChatboxAIAPIError } from '../../shared/models/errors'

interface FileErrorResponse {
  code?: unknown
  detail?: unknown
  title?: unknown
  request_id?: unknown
}

function getErrorResponse(error: string): FileErrorResponse | undefined {
  const json = error.match(/\{[\s\S]*\}/)?.[0]
  if (!json) return

  try {
    const payload = JSON.parse(json) as { error?: FileErrorResponse } | null
    return payload?.error
  } catch {
    return undefined
  }
}

function getErrorMessage(error: string, response?: FileErrorResponse): string {
  if (typeof response?.code === 'string' && Object.hasOwn(ChatboxAIAPIError.codeNameMap, response.code)) {
    return response.code
  }
  if (typeof response?.detail === 'string' && response.detail) return response.detail
  if (typeof response?.title === 'string' && response.title) return response.title
  return error
}

/**
 * Normalize a knowledge-base processing failure before storing it.
 * Stable error codes stay intact so the renderer can attach localized actions.
 */
export function normalizeKnowledgeBaseFileError(errorMessage: string): string {
  return getErrorMessage(errorMessage, getErrorResponse(errorMessage))
}

export function serializeKnowledgeBaseFileError(errorMessage: string, requestId?: string): string {
  const error = normalizeKnowledgeBaseFileError(errorMessage)
  if (!requestId) return error

  const response = Object.hasOwn(ChatboxAIAPIError.codeNameMap, error) ? { code: error } : { detail: error }
  return JSON.stringify({ error: { ...response, request_id: requestId } })
}

export function getKnowledgeBaseFileErrorFields(error: string | null): {
  error: string | null
  errorRequestId?: string
} {
  const response = error ? getErrorResponse(error) : undefined
  if (error && typeof response?.request_id === 'string' && response.request_id) {
    return { error: getErrorMessage(error, response), errorRequestId: response.request_id }
  }
  return { error }
}
