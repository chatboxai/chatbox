import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { convertToModelMessages } from '@shared/services/model-message-converter'
import { generateText } from 'ai'
import { describe, expect, test, vi } from 'vitest'
import { CurrentAttachmentAdapter } from './CurrentAttachmentAdapter'

const { resizeImageDataUrl } = vi.hoisted(() => ({
  resizeImageDataUrl: vi.fn(() => Promise.resolve('data:image/webp;base64,resized')),
}))
vi.mock('@/packages/pic_utils', () => ({ resizeImageDataUrl }))

// PNG header declaring 610 × 10468 pixels.
const HIGH_RESOLUTION_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAEAAAAAwA' // 4096 × 3072
const OVERSIZED_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAmIAACjk'

describe('CurrentAttachmentAdapter', () => {
  test('reads attachment content from the injected blob storage', async () => {
    const get = vi.fn(() => Promise.resolve('attachment content'))
    const adapter = new CurrentAttachmentAdapter({ get })

    await expect(adapter.read('file:one')).resolves.toBe('attachment content')
    expect(get).toHaveBeenCalledWith('file:one')
  })

  test('preserves the existing null fallback on read failure', async () => {
    const adapter = new CurrentAttachmentAdapter({
      get: () => Promise.reject(new Error('read failed')),
    })

    await expect(adapter.read('file:one')).resolves.toBeNull()
  })

  test('passes a supported high-resolution upload through without resizing', async () => {
    resizeImageDataUrl.mockClear()
    const adapter = new CurrentAttachmentAdapter({ get: () => Promise.resolve(HIGH_RESOLUTION_PNG) })
    await expect(adapter.read('picture:input-box')).resolves.toBe(HIGH_RESOLUTION_PNG)
    expect(resizeImageDataUrl).not.toHaveBeenCalled()
  })

  test('preserves high-resolution image bytes in an OpenAI-compatible request', async () => {
    const adapter = new CurrentAttachmentAdapter({ get: () => Promise.resolve(HIGH_RESOLUTION_PNG) })
    const messages = await convertToModelMessages(
      [{ id: 'user', role: 'user', contentParts: [{ type: 'image', storageKey: 'picture:input-box' }] }],
      (key) => adapter.read(key),
      { modelSupportVision: true }
    )
    const fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toMatchObject({
        messages: [
          {
            role: 'user',
            content: [{ type: 'image_url', image_url: { url: HIGH_RESOLUTION_PNG } }],
          },
        ],
      })
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 'synthetic-test',
            object: 'chat.completion',
            created: 1,
            model: 'vision-test',
            choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
          }),
          { headers: { 'content-type': 'application/json' } }
        )
      )
    })
    const model = createOpenAICompatible({
      name: 'test',
      baseURL: 'https://example.test/v1',
      apiKey: 'test-key',
      fetch,
    })('vision-test')
    await expect(generateText({ model, messages, maxRetries: 0 })).resolves.toMatchObject({ text: 'OK' })
    expect(fetch).toHaveBeenCalledOnce()
  })

  test('downscales stored images that exceed vision API dimension limits', async () => {
    const adapter = new CurrentAttachmentAdapter({ get: () => Promise.resolve(OVERSIZED_PNG) })

    await expect(adapter.read('picture:imported')).resolves.toBe('data:image/webp;base64,resized')
    expect(resizeImageDataUrl).toHaveBeenCalledWith(OVERSIZED_PNG, { width: 466, height: 8000 })
  })
})
