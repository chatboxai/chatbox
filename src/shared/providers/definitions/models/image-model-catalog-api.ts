import { z } from 'zod'
import { ApiError } from '../../../models/errors'
import { ModelProviderType, type ProviderModelInfo } from '../../../types'
import type { ModelDependencies } from '../../../types/adapters'
import { compatibleImageApiHeaders } from './openai-compatible-image'

// OpenAI does not define /images/models. Compatible providers commonly use the
// documented /models list envelope for this optional image-only catalog.
const listModelSchema = z.object({
  id: z.string().min(1),
  object: z.literal('model').optional(),
  name: z.string().optional(),
  display_name: z.string().optional(),
})
const standardListSchema = z.object({ object: z.literal('list').optional(), data: z.array(listModelSchema) })
const googleListSchema = z.object({
  models: z.array(z.object({ name: z.string().min(1), displayName: z.string().optional() })),
})
const customModelSchema = z
  .object({
    id: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
    name: z.string().optional(),
    image_generation: z.boolean().optional(),
    image_edit: z.boolean().optional(),
  })
  .refine((model) => !!(model.id || model.model), 'An image model needs an id or model field.')
const customListSchema = z.union([z.object({ value: z.array(customModelSchema) }), z.array(customModelSchema)])

function imageModel(modelId: string, nickname?: string): ProviderModelInfo {
  return { modelId, ...(nickname ? { nickname } : {}), type: 'image', imageGeneration: true, imageEditing: true }
}

/** Parse the provider's conventional list format first, then the custom catalog envelope. */
export function parseImageModelCatalog(
  payload: unknown,
  mode: ModelProviderType = ModelProviderType.OpenAI
): ProviderModelInfo[] {
  if (mode === ModelProviderType.Gemini) {
    const google = googleListSchema.safeParse(payload)
    if (google.success)
      return google.data.models.map((model) => imageModel(model.name.replace(/^models\//, ''), model.displayName))
  }
  const standard = standardListSchema.safeParse(payload)
  if (standard.success) return standard.data.data.map((model) => imageModel(model.id, model.name || model.display_name))
  const custom = customListSchema.safeParse(payload)
  if (custom.success) {
    const models = Array.isArray(custom.data) ? custom.data : custom.data.value
    // Preserve a connection-qualified id: stripping it can route to the wrong backend.
    return models.map((model) => imageModel(model.id || model.model || '', model.name))
  }
  throw new ApiError(
    'Unsupported image model catalog response. Expected a model-list envelope or a custom value array.'
  )
}

export async function fetchImageModelCatalog(
  options: {
    apiHost: string
    apiKey?: string
    mode: ModelProviderType
    useProxy?: boolean
  },
  dependencies: { request: Pick<ModelDependencies['request'], 'apiRequest'> }
): Promise<ProviderModelInfo[]> {
  const headers: Record<string, string> = { ...(compatibleImageApiHeaders(options.apiHost) ?? {}) }
  if (options.mode === ModelProviderType.Claude) {
    headers['anthropic-version'] = '2023-06-01'
    headers['anthropic-dangerous-direct-browser-access'] = 'true'
    if (options.apiKey) headers['x-api-key'] = options.apiKey
  } else if (options.mode === ModelProviderType.Gemini) {
    if (options.apiKey) headers['x-goog-api-key'] = options.apiKey
  } else if (options.apiKey) {
    headers.Authorization = `Bearer ${options.apiKey}`
  }
  const response = await dependencies.request.apiRequest({
    url: `${options.apiHost.replace(/\/+$/, '')}/images/models`,
    method: 'GET',
    headers,
    useProxy: options.useProxy,
    retry: 0,
  })
  if (!response.ok) throw new ApiError('Image model catalog request failed.', await response.text(), response.status)
  return parseImageModelCatalog(await response.json(), options.mode)
}
