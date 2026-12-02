import { describe, expect, it, vi } from 'vitest'
import { ModelProviderType } from '../../../types'
import { fetchImageModelCatalog, parseImageModelCatalog } from './image-model-catalog-api'

describe('image model catalogs', () => {
  it.each([ModelProviderType.OpenAI, ModelProviderType.OpenAIResponses, ModelProviderType.Claude])(
    'parses conventional model lists for %s',
    (mode) => {
      expect(parseImageModelCatalog({ object: 'list', data: [{ id: 'image-model', object: 'model' }] }, mode)).toEqual([
        { modelId: 'image-model', type: 'image', imageGeneration: true, imageEditing: true },
      ])
    }
  )

  it('prefers the conventional envelope over the custom fallback', () => {
    expect(parseImageModelCatalog({ data: [{ id: 'standard' }], value: [{ id: 'custom' }] })[0].modelId).toBe(
      'standard'
    )
  })

  it('parses the native Gemini list', () => {
    expect(
      parseImageModelCatalog(
        { models: [{ name: 'models/gemini-image', displayName: 'Gemini Image' }] },
        ModelProviderType.Gemini
      )
    ).toEqual([
      { modelId: 'gemini-image', nickname: 'Gemini Image', type: 'image', imageGeneration: true, imageEditing: true },
    ])
  })

  it('falls back to the custom catalog and preserves connection-qualified IDs', () => {
    expect(
      parseImageModelCatalog({
        value: [
          {
            id: 'connection-a:gpt-image-2',
            name: 'GPT Image',
            model: 'gpt-image-2',
            image_generation: true,
            image_edit: false,
          },
          { model: 'model-only' },
        ],
        Count: 2,
      })
    ).toEqual([
      {
        modelId: 'connection-a:gpt-image-2',
        nickname: 'GPT Image',
        type: 'image',
        imageGeneration: true,
        imageEditing: true,
      },
      { modelId: 'model-only', type: 'image', imageGeneration: true, imageEditing: true },
    ])
    expect(parseImageModelCatalog([{ id: 'bare' }])[0].modelId).toBe('bare')
  })

  it.each([{}, { data: [{ name: 'missing id' }] }, { value: [{ name: 'missing id' }] }, { value: 'invalid' }])(
    'rejects invalid catalog responses: %j',
    (payload) => expect(() => parseImageModelCatalog(payload)).toThrow('Unsupported image model catalog')
  )

  it.each([
    [ModelProviderType.OpenAI, { Authorization: 'Bearer test-key' }],
    [ModelProviderType.OpenAIResponses, { Authorization: 'Bearer test-key' }],
    [ModelProviderType.Claude, { 'x-api-key': 'test-key', 'anthropic-version': '2023-06-01' }],
    [ModelProviderType.Gemini, { 'x-goog-api-key': 'test-key' }],
  ] as const)('uses the correct authentication for %s', async (mode, headers) => {
    const apiRequest = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [{ id: 'image' }] })))
    await fetchImageModelCatalog(
      { apiHost: 'https://provider.example/v1/', apiKey: 'test-key', mode, useProxy: true },
      { request: { apiRequest } }
    )
    expect(apiRequest).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        url: 'https://provider.example/v1/images/models',
        method: 'GET',
        retry: 0,
        useProxy: true,
        headers: expect.objectContaining(headers),
      })
    )
    if (mode === ModelProviderType.Claude || mode === ModelProviderType.Gemini) {
      expect(apiRequest.mock.calls[0][0].headers.Authorization).toBeUndefined()
    }
  })

  it('retains HTTP status and rejects malformed JSON', async () => {
    const apiRequest = vi.fn().mockResolvedValue(new Response('missing', { status: 404 }))
    await expect(
      fetchImageModelCatalog(
        { apiHost: 'https://provider.example', mode: ModelProviderType.OpenAI },
        { request: { apiRequest } }
      )
    ).rejects.toMatchObject({ statusCode: 404, responseBody: 'missing' })
    apiRequest.mockResolvedValue(new Response('invalid json'))
    await expect(
      fetchImageModelCatalog(
        { apiHost: 'https://provider.example', mode: ModelProviderType.OpenAI },
        { request: { apiRequest } }
      )
    ).rejects.toThrow()
  })
})
