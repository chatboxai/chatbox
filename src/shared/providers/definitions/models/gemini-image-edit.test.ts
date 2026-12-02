import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelDependencies } from '../../../types/adapters'
import CustomGemini from './custom-gemini'
import Gemini from './gemini'

const mocks = vi.hoisted(() => ({ generateText: vi.fn() }))
vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ai')>()),
  generateText: mocks.generateText,
}))

function fixture(custom: boolean) {
  const dependencies: ModelDependencies = {
    request: { apiRequest: vi.fn(), fetchWithOptions: vi.fn() },
    storage: { saveImage: vi.fn(), getImage: vi.fn() },
    sentry: { captureException: vi.fn(), withScope: vi.fn() },
    getRemoteConfig: vi.fn(),
  }
  const model = { modelId: 'gemini-3-pro-image', type: 'image' as const }
  return custom
    ? new CustomGemini({ model, apiKey: 'test-key', apiHost: 'https://provider.test', useProxy: false }, dependencies)
    : new Gemini({ model, geminiAPIKey: 'test-key', geminiAPIHost: 'https://provider.test' }, dependencies)
}

describe('Gemini image editing', () => {
  beforeEach(() => {
    mocks.generateText.mockReset().mockResolvedValue({ files: [{ mediaType: 'image/png', base64: 'AQID' }] })
  })

  it.each([false, true])('passes image input to Gemini (custom: %s)', async (custom) => {
    const imageUrl = 'data:image/png;base64,AQID'
    const callback = vi.fn()
    await expect(
      fixture(custom).paint({ prompt: 'make it blue', images: [{ imageUrl }], num: 1 }, undefined, callback)
    ).resolves.toEqual(['data:image/png;base64,AQID'])
    expect(mocks.generateText).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [
          {
            role: 'user',
            content: [
              { type: 'file', mediaType: 'image', data: imageUrl },
              { type: 'text', text: 'make it blue' },
            ],
          },
        ],
        maxRetries: 0,
      })
    )
    expect(callback).toHaveBeenCalledWith('data:image/png;base64,AQID')
  })
})
