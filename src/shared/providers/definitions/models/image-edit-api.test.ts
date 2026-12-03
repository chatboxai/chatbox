import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../../models/errors'
import type { ModelDependencies } from '../../../types/adapters'
import CustomOpenAI from './custom-openai'
import CustomOpenAIResponses from './custom-openai-responses'
import OpenAI from './openai'
import OpenAIResponses from './openai-responses'

function fixture(kind: 'openai' | 'custom' | 'responses' | 'builtin-responses', modelId = 'gpt-image-1') {
  const request = vi.fn<ModelDependencies['request']['apiRequest']>().mockImplementation(
    async () =>
      new Response(JSON.stringify({ created: 1, data: [{ b64_json: 'AQID' }] }), {
        headers: { 'Content-Type': 'application/json' },
      })
  )
  const dependencies: ModelDependencies = {
    request: { apiRequest: request, fetchWithOptions: vi.fn() },
    storage: { saveImage: vi.fn(), getImage: vi.fn() },
    sentry: { captureException: vi.fn(), withScope: vi.fn() },
    getRemoteConfig: vi.fn(),
  }
  const options = {
    apiKey: 'test-key',
    apiHost: 'https://provider.test/v1',
    model: { modelId, type: 'image' as const },
    useProxy: false,
  }
  const model =
    kind === 'openai'
      ? new OpenAI({ ...options, dalleStyle: 'vivid', injectDefaultMetadata: false }, dependencies)
      : kind === 'custom'
        ? new CustomOpenAI({ ...options, apiPath: '/chat/completions' }, dependencies)
        : kind === 'responses'
          ? new CustomOpenAIResponses({ ...options, apiPath: '/responses' }, dependencies)
          : new OpenAIResponses({ ...options, apiPath: '/responses' }, dependencies)
  return { model, request }
}

const imageUrl =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZp0AAAAASUVORK5CYII='

describe('OpenAI-compatible image editing endpoints', () => {
  it.each(['openai', 'custom', 'responses', 'builtin-responses'] as const)(
    'uses generations then edits with %s',
    async (kind) => {
      const { model, request } = fixture(kind)
      await model.paint({ prompt: 'a bird', num: 1 })
      expect(request.mock.calls[0][0].url).toBe('https://provider.test/v1/images/generations')
      expect(JSON.parse(request.mock.calls[0][0].body as string).prompt).toBe('a bird')

      const callback = vi.fn()
      await model.paint({ prompt: 'make it blue', images: [{ imageUrl }], num: 1 }, undefined, callback)
      const edit = request.mock.calls[1][0]
      expect(edit.url).toBe('https://provider.test/v1/images/edits')
      expect(edit.retry).toBe(0)
      expect(edit.body).toBeInstanceOf(FormData)
      const body = edit.body as FormData
      expect(body.get('prompt')).toBe('make it blue')
      expect(body.get('model')).toBe('gpt-image-1')
      const image = body.get('image') as Blob
      expect(image).toBeInstanceOf(Blob)
      expect(image.type).toBe('image/png')
      expect(image.size).toBeGreaterThan(0)
      expect(callback).toHaveBeenCalledWith('data:image/png;base64,AQID')
    }
  )

  it('edits an attached image on the first request', async () => {
    const { model, request } = fixture('custom')
    await model.paint({ prompt: 'remove the background', images: [{ imageUrl }], num: 1 })
    expect(request).toHaveBeenCalledOnce()
    expect(request.mock.calls[0][0].url).toBe('https://provider.test/v1/images/edits')
  })

  it.each(['openai', 'custom', 'responses', 'builtin-responses'] as const)(
    'requests base64 output for DALL-E 2 edits (%s)',
    async (kind) => {
      const { model, request } = fixture(kind, 'dall-e-2')
      await model.paint({ prompt: 'edit', images: [{ imageUrl }], num: 1 })
      expect((request.mock.calls[0][0].body as FormData).get('response_format')).toBe('b64_json')
    }
  )

  it('rejects a known unsupported model without sending a request', async () => {
    const { model, request } = fixture('custom', 'dall-e-3')
    await expect(model.paint({ prompt: 'edit', images: [{ imageUrl }], num: 1 })).rejects.toThrow(
      'does not support image editing'
    )
    expect(request).not.toHaveBeenCalled()
  })

  it.each([404, 405, 501])(
    'explains an unavailable editing endpoint (HTTP %s) without falling back',
    async (status) => {
      const { model, request } = fixture('custom', 'local-image-model')
      request.mockRejectedValue(new ApiError(`Status Code ${status}`, 'Endpoint not found', status))
      await expect(model.paint({ prompt: 'edit', images: [{ imageUrl }], num: 1 })).rejects.toThrow(
        'does not support image editing'
      )
      expect(request).toHaveBeenCalledOnce()
      expect(request.mock.calls[0][0].url).toContain('/images/edits')
    }
  )

  it('preserves authentication failures instead of reporting unsupported editing', async () => {
    const { model, request } = fixture('custom')
    const error = new ApiError('Invalid API key', undefined, 401)
    request.mockRejectedValue(error)
    await expect(model.paint({ prompt: 'edit', images: [{ imageUrl }], num: 1 })).rejects.toBe(error)
    expect(request).toHaveBeenCalledOnce()
  })

  it('explains a provider rejection of image editing', async () => {
    const { model, request } = fixture('custom')
    request.mockRejectedValue(new ApiError('Status Code 400', 'This model does not support image editing', 400))
    await expect(model.paint({ prompt: 'edit', images: [{ imageUrl }], num: 1 })).rejects.toThrow(
      'does not support image editing'
    )
    expect(request).toHaveBeenCalledOnce()
  })

  it('preserves image-format errors so the user can fix their input', async () => {
    const { model, request } = fixture('custom')
    const error = new ApiError('Status Code 400', 'Unsupported image format', 400)
    request.mockRejectedValue(error)
    await expect(model.paint({ prompt: 'edit', images: [{ imageUrl }], num: 1 })).rejects.toBe(error)
  })
})
