import { ApiError } from '@shared/models/errors'
import { ModelProviderType, type ProviderModelInfo } from '@shared/types'

export function prepareFetchedModel(model: ProviderModelInfo): ProviderModelInfo {
  return model.type === 'image' ? { ...model, imageGeneration: true, imageEditing: true } : model
}

/** Native /models catalogs can contain recognizable image models even without an image-only endpoint. */
function identifyImageModel(model: ProviderModelInfo): ProviderModelInfo {
  const image = /(?:^|[/:])(?:gpt-image-|chatgpt-image-|dall-e-|imagen-|nano-banana|gemini[^/:]*image)/i.test(
    model.modelId
  )
  return image && model.type !== 'image'
    ? { ...model, type: 'image', imageGeneration: true, imageEditing: true }
    : model
}

export function mergeFetchedModelCatalogs(
  regular: ProviderModelInfo[],
  images: ProviderModelInfo[],
  configured: ProviderModelInfo[] = []
): ProviderModelInfo[] {
  const merged = new Map(regular.map((model) => [model.modelId, identifyImageModel(model)]))
  const saved = new Map(configured.map((model) => [model.modelId, model]))
  for (const image of images) {
    const previous = merged.get(image.modelId)
    const current = saved.get(image.modelId)
    merged.set(image.modelId, {
      ...previous,
      ...image,
      nickname: image.nickname || previous?.nickname,
      ...(current?.type === 'image'
        ? { imageGeneration: current.imageGeneration ?? true, imageEditing: current.imageEditing ?? true }
        : {}),
    })
  }
  return [...merged.values()]
}

export interface FetchedModelCatalogs {
  models: ProviderModelInfo[]
  errors: { catalog: 'models' | 'images'; error: unknown }[]
}

export async function fetchModelCatalogs(
  regular: () => Promise<ProviderModelInfo[]>,
  images: () => Promise<ProviderModelInfo[]>,
  configured: ProviderModelInfo[] = []
): Promise<FetchedModelCatalogs> {
  const [modelResult, imageResult] = await Promise.allSettled([regular(), images()])
  const errors: FetchedModelCatalogs['errors'] = []
  if (modelResult.status === 'rejected') errors.push({ catalog: 'models', error: modelResult.reason })
  if (imageResult.status === 'rejected') {
    const error = imageResult.reason
    // An optional catalog missing from an otherwise compatible provider is expected.
    if (!(error instanceof ApiError && [404, 405, 501].includes(error.statusCode ?? 0)))
      errors.push({ catalog: 'images', error })
  }
  return {
    models: mergeFetchedModelCatalogs(
      modelResult.status === 'fulfilled' ? modelResult.value : [],
      imageResult.status === 'fulfilled' ? imageResult.value : [],
      configured
    ),
    errors,
  }
}

export function hasImageCatalogExtension(mode: ModelProviderType): boolean {
  return [
    ModelProviderType.OpenAI,
    ModelProviderType.OpenAIResponses,
    ModelProviderType.Claude,
    ModelProviderType.Gemini,
  ].includes(mode)
}
