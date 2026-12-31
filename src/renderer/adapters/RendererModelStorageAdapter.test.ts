import { describe, expect, it, vi } from 'vitest'
import { RendererModelStorageAdapter } from './RendererModelStorageAdapter'

const { resizeImageDataUrl } = vi.hoisted(() => ({
  resizeImageDataUrl: vi.fn(() => Promise.resolve('data:image/webp;base64,resized')),
}))
vi.mock('@/packages/pic_utils', () => ({ resizeImageDataUrl }))

// PNG header declaring 610 × 10468 pixels.
const HIGH_RESOLUTION_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAEAAAAAwA' // 4096 × 3072
const OVERSIZED_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAmIAACjk'

describe('RendererModelStorageAdapter', () => {
  it('preserves picture keys and normalizes stored base64 values', async () => {
    const setBlob = vi.fn(() => Promise.resolve())
    const getBlob = vi.fn(() => Promise.resolve('encoded-image'))
    const adapter = new RendererModelStorageAdapter({ setBlob, getBlob }, (folder) => `picture:${folder}`)

    await expect(adapter.saveImage('session:message:0', 'data:image/png;base64,value')).resolves.toBe(
      'picture:session:message:0'
    )
    expect(setBlob).toHaveBeenCalledWith('picture:session:message:0', 'data:image/png;base64,value')
    await expect(adapter.getImage('picture:session:message:0')).resolves.toBe('data:image/png;base64,encoded-image')
  })

  it('passes remote image URLs through without reading storage', async () => {
    const getBlob = vi.fn(() => Promise.resolve(null))
    const adapter = new RendererModelStorageAdapter({ setBlob: () => Promise.resolve(), getBlob }, (folder) => folder)

    await expect(adapter.getImage('https://example.com/image.png')).resolves.toBe('https://example.com/image.png')
    expect(getBlob).not.toHaveBeenCalled()
  })

  it('passes a supported high-resolution upload through without resizing', async () => {
    resizeImageDataUrl.mockClear()
    const getBlob = vi.fn(() => Promise.resolve(HIGH_RESOLUTION_PNG))
    const adapter = new RendererModelStorageAdapter({ setBlob: () => Promise.resolve(), getBlob }, (folder) => folder)
    await expect(adapter.getImage('picture:input-box')).resolves.toBe(HIGH_RESOLUTION_PNG)
    expect(resizeImageDataUrl).not.toHaveBeenCalled()
  })

  it('downscales stored images that exceed vision API dimension limits', async () => {
    const getBlob = vi.fn(() => Promise.resolve(OVERSIZED_PNG))
    const adapter = new RendererModelStorageAdapter({ setBlob: () => Promise.resolve(), getBlob }, (folder) => folder)

    await expect(adapter.getImage('picture:imported')).resolves.toBe('data:image/webp;base64,resized')
    expect(resizeImageDataUrl).toHaveBeenCalledWith(OVERSIZED_PNG, { width: 466, height: 8000 })
  })
})
