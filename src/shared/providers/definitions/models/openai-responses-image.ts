import type { OpenAIProvider } from '@ai-sdk/openai'
import { generateText, ToolChoiceViolationError } from 'ai'
import { ApiError } from '../../../models/errors'
import { rethrowImageAPIError } from '../../../models/image-api-error'
import type { ModelInterface } from '../../../models/types'
import { getOpenAIImageGenerationOptions } from './openai-compatible-image'

export type ImagePaintParams = Parameters<ModelInterface['paint']>[0]

/** Dedicated image models are Images API models, not top-level Responses models. */
export function usesOpenAIImagesAPI(modelId: string): boolean {
  return /(?:^|\/)(?:gpt-image-|chatgpt-image-|dall-e-)/i.test(modelId)
}

export async function paintWithOpenAIResponses(
  provider: OpenAIProvider,
  modelId: string,
  params: ImagePaintParams,
  signal?: AbortSignal,
  callback?: (dataUrl: string) => void | Promise<void>
): Promise<string[]> {
  const editing = !!params.images?.length
  const images: string[] = []
  const noImageMessage = `Responses model ${modelId} returned no image. Select a mainline model and provider that support the image_generation tool.`
  for (let index = 0; index < params.num; index++) {
    const result = await generateText({
      model: provider.responses(modelId),
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: params.prompt },
            ...(params.images ?? []).map((image) => ({
              type: 'file' as const,
              mediaType: 'image',
              data: /^https?:\/\//.test(image.imageUrl) ? new URL(image.imageUrl) : image.imageUrl,
            })),
          ],
        },
      ],
      tools: {
        image_generation: provider.tools.imageGeneration({
          action: editing ? 'edit' : 'generate',
          outputFormat: 'png',
          ...getOpenAIImageGenerationOptions(modelId, params.aspectRatio),
        }),
      },
      toolChoice: { type: 'tool', toolName: 'image_generation' },
      providerOptions: { openai: { store: false } },
      abortSignal: signal,
      maxRetries: 0,
    }).catch((error: unknown) => {
      if (ToolChoiceViolationError.isInstance(error)) throw new ApiError(noImageMessage)
      return rethrowImageAPIError(error, modelId, 'the Responses API image_generation tool', editing)
    })
    const generated = result.toolResults.flatMap((tool) => {
      const output = tool.output
      return tool.toolName === 'image_generation' &&
        output &&
        typeof output === 'object' &&
        'result' in output &&
        typeof output.result === 'string' &&
        output.result
        ? [output.result]
        : []
    })
    if (!generated.length) {
      throw new ApiError(noImageMessage)
    }
    for (const data of generated) {
      const dataUrl = `data:image/png;base64,${data}`
      await callback?.(dataUrl)
      images.push(dataUrl)
    }
  }
  return images
}
