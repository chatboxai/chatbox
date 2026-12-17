import { describe, expect, test, vi } from 'vitest'
import { CurrentAttachmentAdapter } from './CurrentAttachmentAdapter'

const { resizeImageDataUrl } = vi.hoisted(() => ({
  resizeImageDataUrl: vi.fn(() => Promise.resolve('data:image/webp;base64,resized')),
}))
vi.mock('@/packages/pic_utils', () => ({ resizeImageDataUrl }))

// PNG header declaring 610 × 10468 pixels.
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

  test('downscales stored images that exceed vision API dimension limits', async () => {
    const adapter = new CurrentAttachmentAdapter({ get: () => Promise.resolve(OVERSIZED_PNG) })

    await expect(adapter.read('picture:imported')).resolves.toBe('data:image/webp;base64,resized')
    expect(resizeImageDataUrl).toHaveBeenCalledWith(OVERSIZED_PNG, { width: 466, height: 8000 })
  })
})
