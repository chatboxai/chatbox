import { ApiError } from '@shared/models/errors'
import { ModelProviderType, type ProviderModelInfo } from '@shared/types'
import { describe, expect, it } from 'vitest'
import {
  fetchModelCatalogs,
  hasImageCatalogExtension,
  mergeFetchedModelCatalogs,
  prepareFetchedModel,
} from './-fetchModels'

const image: ProviderModelInfo = { modelId: 'image', type: 'image', imageGeneration: true, imageEditing: true }

describe('combined model fetching', () => {
  it('deduplicates image entries, retains metadata and preserves configured capabilities', () => {
    expect(
      mergeFetchedModelCatalogs(
        [
          { modelId: 'chat', type: 'chat' },
          { modelId: 'image', type: 'chat', contextWindow: 1000, nickname: 'Saved name' },
        ],
        [image],
        [{ ...image, imageGeneration: false }]
      )
    ).toEqual([
      { modelId: 'chat', type: 'chat' },
      { ...image, contextWindow: 1000, nickname: 'Saved name', imageGeneration: false },
    ])
  })

  it('recognizes native image models in the regular catalog', () => {
    const models = mergeFetchedModelCatalogs(
      [
        'gpt-image-2',
        'dall-e-3',
        'gemini-2.5-flash-image',
        'gemini-3-pro-image-preview',
        'imagen-4.0-generate-001',
        'nano-banana-pro',
        'claude-sonnet',
      ].map((modelId) => ({ modelId })),
      []
    )
    expect(models.slice(0, 6).every((model) => model.type === 'image')).toBe(true)
    expect(models[6].type).toBeUndefined()
  })

  it('adds fetched images with both capabilities enabled', () => {
    expect(prepareFetchedModel({ ...image, imageGeneration: false, imageEditing: false })).toEqual(image)
    expect(prepareFetchedModel({ modelId: 'chat', type: 'chat' })).toEqual({ modelId: 'chat', type: 'chat' })
  })

  it.each([404, 405, 501])('keeps regular models when the optional endpoint is unavailable (%i)', async (status) => {
    expect(
      await fetchModelCatalogs(
        () => Promise.resolve([{ modelId: 'chat' }]),
        () => Promise.reject(new ApiError('Unavailable', '', status))
      )
    ).toEqual({ models: [{ modelId: 'chat' }], errors: [] })
  })

  it('keeps images and reports regular catalog errors', async () => {
    const error = new Error('regular request failed')
    expect(
      await fetchModelCatalogs(
        () => Promise.reject(error),
        () => Promise.resolve([image])
      )
    ).toEqual({ models: [image], errors: [{ catalog: 'models', error }] })
  })

  it('reports unexpected image catalog failures while keeping regular models', async () => {
    const error = new ApiError('Unauthorized', '', 401)
    expect(
      await fetchModelCatalogs(
        () => Promise.resolve([{ modelId: 'chat' }]),
        () => Promise.reject(error)
      )
    ).toEqual({ models: [{ modelId: 'chat' }], errors: [{ catalog: 'images', error }] })
  })

  it('enables the optional endpoint for all four requested protocols', () => {
    for (const mode of [
      ModelProviderType.OpenAI,
      ModelProviderType.OpenAIResponses,
      ModelProviderType.Claude,
      ModelProviderType.Gemini,
    ])
      expect(hasImageCatalogExtension(mode)).toBe(true)
    expect(hasImageCatalogExtension(ModelProviderType.ChatboxAI)).toBe(false)
  })
})
