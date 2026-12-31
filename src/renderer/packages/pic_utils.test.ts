import { afterEach, describe, expect, test, vi } from 'vitest'
import {
  calculateImageResizeSize,
  calculateSvgRasterSize,
  getChatUploadImageDataUrl,
  getImageBase64AndResize,
  MAX_CANVAS_AREA,
  svgHasUnsafeResources,
  svgToPngBase64,
} from './pic_utils'

function svgElement(localName: string, attributes: Record<string, string> = {}, textContent = ''): Element {
  return {
    attributes: Object.entries(attributes).map(([attributeName, value]) => ({
      localName: attributeName,
      name: attributeName,
      namespaceURI: null,
      value,
    })),
    localName,
    namespaceURI: 'http://www.w3.org/2000/svg',
    textContent,
  } as unknown as Element
}

function svgDocument(elements: Element[]): Document {
  return {
    getElementsByTagName: (name: string) => (name === '*' ? elements : []),
  } as unknown as Document
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('calculateImageResizeSize', () => {
  test('keeps both dimensions nonzero for extreme aspect ratios', () => {
    expect(calculateImageResizeSize(16_384, 1)).toEqual({ width: 1568, height: 1 })
    expect(calculateImageResizeSize(1, 16_384)).toEqual({ width: 1, height: 1568 })
  })

  test('applies the model short-side limit while preserving the aspect ratio', () => {
    expect(calculateImageResizeSize(1200, 1000)).toEqual({ width: 921, height: 768 })
  })
})

describe('high-resolution chat image uploads', () => {
  function pngFile(width: number, height: number) {
    const header = new Uint8Array(24)
    header.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
    new DataView(header.buffer).setUint32(16, width)
    new DataView(header.buffer).setUint32(20, height)
    return new File([header], 'fixture.png', { type: 'image/png' })
  }

  function jpegFile(width: number, height: number) {
    // Minimal JPEG SOF marker. Actual browser decoding is exercised separately.
    return new File(
      [new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 7, 8, height >> 8, height & 255, width >> 8, width & 255])],
      'fixture.jpg',
      { type: 'image/jpeg' }
    )
  }

  function mockCanvas(width: number, height: number, dataUrl = 'data:image/png;base64,AAAA') {
    const drawImage = vi.fn()
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage }),
      toDataURL: vi.fn(() => dataUrl),
    }
    class MockImage {
      onload: (() => void) | null = null
      onerror: ((error: unknown) => void) | null = null
      width = width
      height = height
      set src(_value: string) {
        queueMicrotask(() => this.onload?.())
      }
    }
    const createObjectURL = vi.fn(() => 'blob:test')
    const revokeObjectURL = vi.fn()
    vi.stubGlobal('Image', MockImage)
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
    vi.stubGlobal('document', { createElement: () => canvas })
    return { canvas, drawImage, createObjectURL, revokeObjectURL }
  }

  test.each([
    [4096, 3072, { width: 1023, height: 767 }],
    [1325, 1417, { width: 768, height: 821 }],
    [512, 384, { width: 512, height: 384 }],
  ])('preserves compatibility dimensions for %i × %i inputs', (width, height, expected) => {
    expect(calculateImageResizeSize(width, height)).toEqual(expected)
    expect(calculateImageResizeSize(width, height, true)).toEqual({ width, height })
  })

  test.each([
    [8192, 4096, { width: 4096, height: 2048 }],
    [4096, 8192, { width: 2048, height: 4096 }],
    [16384, 1, { width: 4096, height: 1 }],
    [8192, 8192, { width: 4096, height: 4096 }],
  ])('bounds high-resolution output for %i × %i inputs', (width, height, expected) => {
    expect(calculateImageResizeSize(width, height, true)).toEqual(expected)
    expect(expected.width * expected.height).toBeLessThanOrEqual(MAX_CANVAS_AREA)
  })

  test('uses higher JPEG resolution and quality only when enabled', async () => {
    const file = jpegFile(4096, 3072)
    const mock = mockCanvas(4096, 3072, 'data:image/jpeg;base64,AAAA')
    await getChatUploadImageDataUrl(file)
    expect(mock.canvas).toMatchObject({ width: 1023, height: 767 })
    expect(mock.canvas.toDataURL).toHaveBeenLastCalledWith('image/jpeg', 0.9)
    await getChatUploadImageDataUrl(file, true)
    expect(mock.canvas).toMatchObject({ width: 4096, height: 3072 })
    expect(mock.canvas.toDataURL).toHaveBeenLastCalledWith('image/jpeg', 0.95)
    expect(mock.revokeObjectURL).toHaveBeenCalledTimes(2)
  })

  test('PNG keeps dimensions and transparency by retaining the PNG output format', async () => {
    const mock = mockCanvas(1325, 1417)
    await getChatUploadImageDataUrl(pngFile(1325, 1417), true)
    expect(mock.canvas).toMatchObject({ width: 1325, height: 1417 })
    expect(mock.canvas.toDataURL).toHaveBeenCalledWith('image/png', 1)
  })

  test('does not change transcodes of other formats or tool callers', async () => {
    const mock = mockCanvas(4096, 3072)
    await getChatUploadImageDataUrl(new File(['fixture'], 'fixture.gif', { type: 'image/gif' }), true)
    expect(mock.canvas).toMatchObject({ width: 1023, height: 767 })
    await getImageBase64AndResize(pngFile(4096, 3072), { outputType: 'image/webp', quality: 0.85 })
    expect(mock.canvas).toMatchObject({ width: 1023, height: 767 })
    expect(mock.canvas.toDataURL).toHaveBeenLastCalledWith('image/webp', 0.85)
    await getImageBase64AndResize(pngFile(4096, 3072), { size: { width: 800, height: 600 } })
    expect(mock.canvas).toMatchObject({ width: 800, height: 600 })
  })

  test.each([
    [16385, 1],
    [1, 16385],
    [8192, 8192],
    [0, 500],
  ])('rejects invalid or oversized source %i × %i before decoding', async (width, height) => {
    const mock = mockCanvas(width, height)
    await expect(getChatUploadImageDataUrl(pngFile(width, height), true)).rejects.toThrow('oversized')
    expect(mock.createObjectURL).not.toHaveBeenCalled()
  })

  test('rejects oversized source files before reading or decoding', async () => {
    const mock = mockCanvas(4096, 3072)
    const file = new File([new Uint8Array(20 * 1024 * 1024 + 1)], 'fixture.png', { type: 'image/png' })
    const read = vi.spyOn(file, 'arrayBuffer')
    await expect(getChatUploadImageDataUrl(file, true)).rejects.toThrow('20 MB')
    expect(read).not.toHaveBeenCalled()
    expect(mock.createObjectURL).not.toHaveBeenCalled()
  })

  test('rejects excessive encoded bytes rather than silently sending a reduced image', async () => {
    const bytes = 10 * 1024 * 1024 + 1
    const encoded = `${'A'.repeat(Math.ceil(bytes / 3) * 4 - 1)}=`
    mockCanvas(4096, 3072, `data:image/png;base64,${encoded}`)
    await expect(getChatUploadImageDataUrl(pngFile(4096, 3072), true)).rejects.toThrow('exceeds 10 MB')
  })

  test('rejects a failed canvas encode instead of saving a blank image or leaving a hanging upload', async () => {
    const mock = mockCanvas(4096, 3072, 'data:,')
    await expect(getChatUploadImageDataUrl(pngFile(4096, 3072), true)).rejects.toThrow('too large to encode')
    mock.canvas.toDataURL.mockImplementation(() => {
      throw new Error('canvas failure')
    })
    await expect(getChatUploadImageDataUrl(pngFile(4096, 3072), true)).rejects.toThrow('canvas failure')
    expect(mock.revokeObjectURL).toHaveBeenCalledTimes(2)
  })
})

describe('calculateSvgRasterSize', () => {
  test('preserves the existing 2x raster scale for ordinary SVGs', () => {
    expect(calculateSvgRasterSize(640, 480)).toEqual({ width: 1280, height: 960 })
  })

  test('bounds large square SVGs before allocating the canvas', () => {
    expect(calculateSvgRasterSize(10_000, 10_000, { maxOutputDimension: 1568 })).toEqual({
      width: 1568,
      height: 1568,
    })
  })

  test('keeps aspect ratio when bounding a large SVG', () => {
    expect(calculateSvgRasterSize(10_000, 5_000, { maxOutputDimension: 1568 })).toEqual({
      width: 1568,
      height: 784,
    })
  })

  test('keeps the output inside the smallest mobile canvas area', () => {
    for (const [width, height] of [
      [10_200, 5_952],
      [19_200, 5_952],
    ]) {
      const size = calculateSvgRasterSize(width, height)
      expect(size.width * size.height).toBeLessThanOrEqual(MAX_CANVAS_AREA)
      expect(size.width / size.height).toBeCloseTo(width / height, 2)
    }
    expect(calculateSvgRasterSize(100_000, 100_000)).toEqual({ width: 4096, height: 4096 })
  })

  test('keeps each side of a long narrow SVG inside the canvas side limit', () => {
    for (const [width, height] of [
      [33_088, 82],
      [68_968, 82],
      [82, 68_968],
    ]) {
      const size = calculateSvgRasterSize(width, height)
      expect(Math.max(size.width, size.height)).toBe(65_535)
      expect(Math.min(size.width, size.height)).toBeGreaterThan(70)
    }
  })

  test('rejects invalid source dimensions', () => {
    expect(() => calculateSvgRasterSize(Number.POSITIVE_INFINITY, 100)).toThrow('invalid dimensions')
  })

  test('accepts only resource-isolated SVG elements and attributes', () => {
    expect(
      svgHasUnsafeResources(
        svgDocument([
          svgElement('svg', { xmlns: 'http://www.w3.org/2000/svg' }),
          svgElement('defs'),
          svgElement('linearGradient'),
          svgElement('rect', { fill: 'url(#paint)' }),
        ])
      )
    ).toBe(false)

    expect(svgHasUnsafeResources(svgDocument([svgElement('feImage')]))).toBe(true)
    expect(svgHasUnsafeResources(svgDocument([svgElement('foreignObject')]))).toBe(true)
    expect(svgHasUnsafeResources(svgDocument([svgElement('rect', { style: 'fill: url(external.png)' })]))).toBe(true)
    expect(svgHasUnsafeResources(svgDocument([svgElement('use', { href: 'data:image/png;base64,AA==' })]))).toBe(true)
  })

  test('rejects unsafe SVG resources before browser decoding', async () => {
    const parsedDocument = svgDocument([svgElement('svg'), svgElement('feImage')])
    class MockDOMParser {
      parseFromString() {
        return parsedDocument
      }
    }
    const imageConstructor = vi.fn()
    vi.stubGlobal('DOMParser', MockDOMParser)
    vi.stubGlobal('Image', imageConstructor)

    const svg = '<svg><image href="data:image/png;base64,AA==" /></svg>'
    await expect(
      svgToPngBase64(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`, {
        strictResourceIsolation: true,
      })
    ).rejects.toThrow('contains resources that are not supported')
    expect(imageConstructor).not.toHaveBeenCalled()
  })

  test('rejects an empty canvas result instead of returning a blank data URL', async () => {
    const svgRoot = { getAttribute: () => null }
    class MockDOMParser {
      parseFromString() {
        return { documentElement: svgRoot, getElementsByTagName: () => [] }
      }
    }
    class MockImage {
      onload: (() => void) | null = null
      onerror: ((error: unknown) => void) | null = null
      width = 9000
      height = 9000
      set src(_value: string) {
        queueMicrotask(() => this.onload?.())
      }
    }
    vi.stubGlobal('DOMParser', MockDOMParser)
    vi.stubGlobal('Image', MockImage)
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: vi.fn() }),
        toDataURL: () => 'data:,',
      }),
    })

    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="9000" height="9000"></svg>'
    await expect(svgToPngBase64(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`)).rejects.toThrow(
      'too large to rasterize'
    )
  })
})
