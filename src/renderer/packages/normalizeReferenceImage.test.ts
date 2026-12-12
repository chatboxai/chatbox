/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { normalizeReferenceImage } from './normalizeReferenceImage'

const png =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO/a5WQAAAAASUVORK5CYII='
const drawImage = vi.fn()

beforeEach(() => {
  drawImage.mockClear()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage,
  } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,cG5n')
  class FakeImage {
    naturalWidth = 101
    naturalHeight = 77
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    set src(value: string) {
      if (value.endsWith('YmFk')) this.onerror?.()
      else this.onload?.()
    }
  }
  vi.stubGlobal('Image', FakeImage)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('preserves supported, decodable images and remote references', async () => {
  expect(await normalizeReferenceImage(png)).toBe(png)
  expect(await normalizeReferenceImage('https://example.com/reference.png')).toBe('https://example.com/reference.png')
  expect(drawImage).not.toHaveBeenCalled()
})

it('rejects empty or undecodable images even when their MIME type is supported', async () => {
  await expect(normalizeReferenceImage('data:image/png;base64,')).rejects.toThrow('empty')
  await expect(normalizeReferenceImage('data:image/png;base64,YmFk')).rejects.toThrow('decode')
})

it('rasterizes other decodable images as PNG', async () => {
  expect(await normalizeReferenceImage('data:image/bmp;base64,Qk0=')).toBe('data:image/png;base64,cG5n')
  expect(drawImage).toHaveBeenCalledOnce()
  expect(HTMLCanvasElement.prototype.toDataURL).toHaveBeenCalledWith('image/png')
})

it('rejects canvas encoding failures', async () => {
  vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockReturnValue('data:,')
  await expect(normalizeReferenceImage('data:image/bmp;base64,Qk0=')).rejects.toThrow('encode')
})
