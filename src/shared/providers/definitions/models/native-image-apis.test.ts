import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../../models/errors'
import type { ModelDependencies } from '../../../types/adapters'
import Claude from './claude'
import CustomClaude from './custom-claude'
import CustomGemini from './custom-gemini'
import CustomOpenAIResponses from './custom-openai-responses'
import Gemini from './gemini'
import OpenAIResponses from './openai-responses'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZp0AAAAASUVORK5CYII='
const imageUrl = `data:image/png;base64,${png}`
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
const responsesImage = () =>
  json({
    id: 'response-1',
    created_at: 1,
    model: 'gpt-mainline',
    status: 'completed',
    output: [{ id: 'image-1', type: 'image_generation_call', status: 'completed', result: png }],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  })
const geminiImage = () =>
  json({
    candidates: [
      {
        content: { role: 'model', parts: [{ inlineData: { mimeType: 'image/png', data: png } }] },
        finishReason: 'STOP',
      },
    ],
    usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
  })

function dependencies(request: ModelDependencies['request']['apiRequest']): ModelDependencies {
  return {
    request: { apiRequest: request, fetchWithOptions: vi.fn() },
    storage: { saveImage: vi.fn(), getImage: vi.fn() },
    sentry: { captureException: vi.fn(), withScope: vi.fn() },
    getRemoteConfig: vi.fn(),
  }
}

function responses(custom: boolean) {
  const request = vi
    .fn<ModelDependencies['request']['apiRequest']>()
    .mockImplementation(() => Promise.resolve(responsesImage()))
  const options = {
    apiKey: 'test-key',
    apiHost: 'https://provider.test/v1',
    apiPath: '/custom/responses',
    model: { modelId: 'gpt-mainline', type: 'image' as const },
    useProxy: true,
  }
  return {
    request,
    model: custom
      ? new CustomOpenAIResponses(options, dependencies(request))
      : new OpenAIResponses(options, dependencies(request)),
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('native Responses image workflows', () => {
  it.each([false, true])(
    'generates and repeatedly edits using the configured Responses endpoint (custom: %s)',
    async (custom) => {
      const { request, model } = responses(custom)
      const callback = vi.fn()
      const signal = new AbortController().signal
      await expect(model.paint({ prompt: 'a bird', num: 1, aspectRatio: '3:2' }, signal, callback)).resolves.toEqual([
        imageUrl,
      ])
      await expect(
        model.paint({ prompt: 'make it blue', images: [{ imageUrl }], num: 1 }, signal, callback)
      ).resolves.toEqual([imageUrl])
      await model.paint({ prompt: 'add clouds', images: [{ imageUrl }], num: 1 })
      expect(request).toHaveBeenCalledTimes(3)
      const first = request.mock.calls[0][0]
      expect(first).toMatchObject({
        url: 'https://provider.test/v1/custom/responses',
        method: 'POST',
        useProxy: true,
        retry: 0,
        signal,
      })
      const body = JSON.parse(first.body as string)
      expect(body.model).toBe('gpt-mainline')
      expect(body.store).toBe(false)
      expect(body.tools).toEqual([
        expect.objectContaining({
          type: 'image_generation',
          action: 'generate',
          output_format: 'png',
          size: '1536x1024',
        }),
      ])
      expect(body.tool_choice).toEqual({ type: 'image_generation' })
      const edited = JSON.parse(request.mock.calls[1][0].body as string)
      expect(edited.tools[0].action).toBe('edit')
      expect(edited.input[0].content).toEqual(expect.arrayContaining([{ type: 'input_image', image_url: imageUrl }]))
      expect(JSON.parse(request.mock.calls[2][0].body as string).tools[0].action).toBe('edit')
      expect(callback).toHaveBeenCalledTimes(2)
      expect(callback).toHaveBeenCalledWith(imageUrl)
    }
  )

  it('edits an attached image on the first request', async () => {
    const { model, request } = responses(true)
    await model.paint({ prompt: 'remove background', images: [{ imageUrl }], num: 1 })
    expect(JSON.parse(request.mock.calls[0][0].body as string).tools[0].action).toBe('edit')
    expect(request).toHaveBeenCalledOnce()
  })

  it('persists each response image before sending the next request', async () => {
    const { model, request } = responses(true)
    const order: string[] = []
    request.mockImplementation(() => {
      order.push('request')
      return Promise.resolve(responsesImage())
    })
    await model.paint({ prompt: 'two birds', num: 2 }, undefined, () => {
      order.push('persist')
    })
    expect(order).toEqual(['request', 'persist', 'request', 'persist'])
  })

  it.each([400, 404, 405, 501])('explains an unsupported image tool without falling back (HTTP %s)', async (status) => {
    const { model, request } = responses(true)
    request.mockRejectedValue(new ApiError('Request failed', 'The image_generation tool is not supported', status))
    await expect(model.paint({ prompt: 'edit', images: [{ imageUrl }], num: 1 })).rejects.toThrow(
      'does not support image editing'
    )
    expect(request).toHaveBeenCalledOnce()
    expect(request.mock.calls[0][0].url).toContain('/responses')
  })

  it('rejects text-only output instead of silently accepting or resubmitting the request', async () => {
    const { model, request } = responses(true)
    request.mockResolvedValue(
      json({
        output: [
          {
            type: 'message',
            id: 'message-1',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: 'Only text', annotations: [] }],
          },
        ],
      })
    )
    await expect(model.paint({ prompt: 'image', num: 1 })).rejects.toThrow('returned no image')
    expect(request).toHaveBeenCalledOnce()
  })

  it.each([401, 429])('preserves authentication and quota errors (HTTP %s)', async (status) => {
    const { model, request } = responses(true)
    const error = new ApiError('Upstream rejected request', undefined, status)
    request.mockRejectedValue(error)
    await expect(model.paint({ prompt: 'image', num: 1 })).rejects.toBe(error)
    expect(request).toHaveBeenCalledOnce()
  })
})

describe('native Gemini image workflows', () => {
  it.each([false, true])('uses generateContent with image output and seeded edits (custom: %s)', async (custom) => {
    const request = vi
      .fn<ModelDependencies['request']['apiRequest']>()
      .mockImplementation(() => Promise.resolve(geminiImage()))
    const fetch = vi.fn<typeof globalThis.fetch>((url, init) => {
      const headers: Record<string, string> = {}
      new Headers(init?.headers).forEach((value, key) => {
        headers[key] = value
      })
      return request({
        url: url.toString(),
        method: 'POST',
        body: init?.body,
        headers,
      })
    })
    vi.stubGlobal('fetch', fetch)
    const options = { model: { modelId: 'gemini-3-pro-image', type: 'image' as const } }
    const model = custom
      ? new CustomGemini(
          { ...options, apiKey: 'test-key', apiHost: 'https://provider.test', useProxy: true },
          dependencies(request)
        )
      : new Gemini(
          { ...options, geminiAPIKey: 'test-key', geminiAPIHost: 'https://provider.test' },
          dependencies(request)
        )
    const callback = vi.fn()
    await model.paint({ prompt: 'a bird', num: 1, aspectRatio: '16:9' }, undefined, callback)
    await model.paint({ prompt: 'make it blue', images: [{ imageUrl }], num: 1 }, undefined, callback)
    const first = request.mock.calls[0][0]
    expect(first.url).toBe('https://provider.test/v1beta/models/gemini-3-pro-image:generateContent')
    const body = JSON.parse(first.body as string)
    expect(body.generationConfig.responseModalities).toEqual(['TEXT', 'IMAGE'])
    expect(body.generationConfig.imageConfig.aspectRatio).toBe('16:9')
    const edit = JSON.parse(request.mock.calls[1][0].body as string)
    expect(edit.contents[0].parts).toEqual(
      expect.arrayContaining([{ inlineData: { mimeType: 'image/png', data: png } }])
    )
    expect(callback).toHaveBeenCalledTimes(2)
    expect(callback).toHaveBeenCalledWith(imageUrl)
    if (custom) expect(first).toMatchObject({ useProxy: true, retry: 0 })
  })

  it('supports explicitly configured image-model aliases', async () => {
    const request = vi
      .fn<ModelDependencies['request']['apiRequest']>()
      .mockImplementation(() => Promise.resolve(geminiImage()))
    const model = new CustomGemini(
      { model: { modelId: 'my-image-alias', type: 'image' }, apiKey: 'key', apiHost: 'https://provider.test' },
      dependencies(request)
    )
    await expect(model.paint({ prompt: 'edit', images: [{ imageUrl }], num: 1 })).resolves.toEqual([imageUrl])
    expect(request.mock.calls[0][0].url).toContain('my-image-alias:generateContent')
  })

  it('rejects Gemini text-only output with a clear image capability error', async () => {
    const request = vi
      .fn<ModelDependencies['request']['apiRequest']>()
      .mockResolvedValue(
        json({ candidates: [{ content: { role: 'model', parts: [{ text: 'Text only' }] }, finishReason: 'STOP' }] })
      )
    const model = new CustomGemini(
      { model: { modelId: 'image-alias', type: 'image' }, apiKey: 'key', apiHost: 'https://provider.test' },
      dependencies(request)
    )
    await expect(model.paint({ prompt: 'edit', images: [{ imageUrl }], num: 1 })).rejects.toThrow('returned no image')
    expect(request).toHaveBeenCalledOnce()
  })

  it('explains unsupported Gemini image output without retrying or using another endpoint', async () => {
    const request = vi
      .fn<ModelDependencies['request']['apiRequest']>()
      .mockRejectedValue(new ApiError('Rejected', 'This model does not support image generation', 400))
    const model = new CustomGemini(
      { model: { modelId: 'image-alias', type: 'image' }, apiKey: 'key', apiHost: 'https://provider.test' },
      dependencies(request)
    )
    await expect(model.paint({ prompt: 'edit', images: [{ imageUrl }], num: 1 })).rejects.toThrow(
      'does not support image editing'
    )
    expect(request).toHaveBeenCalledOnce()
  })

  it('preserves cancellation from the Gemini transport', async () => {
    const cancelled = Object.assign(new Error('Cancelled'), { name: 'AbortError' })
    const request = vi.fn<ModelDependencies['request']['apiRequest']>().mockRejectedValue(cancelled)
    const model = new CustomGemini(
      { model: { modelId: 'image-alias', type: 'image' }, apiKey: 'key', apiHost: 'https://provider.test' },
      dependencies(request)
    )
    await expect(model.paint({ prompt: 'edit', images: [{ imageUrl }], num: 1 })).rejects.toBe(cancelled)
    expect(request).toHaveBeenCalledOnce()
  })
})

describe('Claude image output capability', () => {
  it.each([false, true])('rejects generation and editing before a request (custom: %s)', async (custom) => {
    const request = vi.fn<ModelDependencies['request']['apiRequest']>()
    const model = custom
      ? new CustomClaude(
          { apiKey: 'key', apiHost: 'https://provider.test', model: { modelId: 'claude-model', type: 'image' } },
          dependencies(request)
        )
      : new Claude(
          {
            claudeApiKey: 'key',
            claudeApiHost: 'https://provider.test',
            model: { modelId: 'claude-model', type: 'image' },
          },
          dependencies(request)
        )
    await expect(model.paint({ prompt: 'image', num: 1 })).rejects.toThrow('cannot generate or edit images')
    await expect(model.paint({ prompt: 'edit', images: [{ imageUrl }], num: 1 })).rejects.toThrow(
      'image input and text output only'
    )
    expect(request).not.toHaveBeenCalled()
  })
})
