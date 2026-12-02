import { APICallError } from 'ai'
import { ApiError } from './errors'

export const CLAUDE_IMAGE_OUTPUT_UNSUPPORTED =
  'Claude API mode supports image input and text output only. It cannot generate or edit images. Choose an image-capable OpenAI or Gemini provider.'

/** Unsupported image protocols must not fall back to another potentially billable request. */
export function rethrowImageAPIError(error: unknown, modelId: string, protocol: string, editing: boolean): never {
  if (APICallError.isInstance(error) || error instanceof ApiError) {
    const detail = `${error.message} ${error.responseBody ?? ''}`
    const unsupported =
      [404, 405, 501].includes(error.statusCode ?? 0) ||
      ([400, 422].includes(error.statusCode ?? 0) &&
        /not support|unsupported|not available|not implemented/i.test(detail) &&
        /edit|image[_ -]?generation|response[_ ]?modalities|image[_ -]?output|unsupported model|model.{0,80}(?:is not supported|is unsupported)/i.test(
          detail
        ))
    if (unsupported) {
      throw new ApiError(
        `Image model ${modelId} or its provider does not support image ${editing ? 'editing' : 'generation'} through ${protocol}. Choose a model and provider that support this image workflow.`,
        error.responseBody,
        error.statusCode
      )
    }
  }
  throw error
}
