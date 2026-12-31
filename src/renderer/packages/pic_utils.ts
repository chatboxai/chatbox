import { type ResizeImageDataUrl, readRasterImageBounds } from '@shared/image-dimensions'
/**
 * 获取图片base64，在必要时缩小到主流模型支持的尺寸，同时支持将 svg、gif 等文件转成 png 格式
 * @param file 图片文件
 * @returns 图片base64
 */
export const MODEL_IMAGE_MAX_DIMENSION = 1568
const HIGH_RESOLUTION_UPLOAD_MAX_DIMENSION = 4096
const HIGH_RESOLUTION_UPLOAD_MAX_SOURCE_BYTES = 20 * 1024 * 1024
const HIGH_RESOLUTION_UPLOAD_MAX_SOURCE_DIMENSION = 16_384
const HIGH_RESOLUTION_UPLOAD_MAX_SOURCE_PIXELS = 32 * 1024 * 1024
const HIGH_RESOLUTION_UPLOAD_MAX_BYTES = 10 * 1024 * 1024

export function calculateImageResizeSize(
  originalWidth: number,
  originalHeight: number,
  highResolution = false
): {
  width: number
  height: number
} {
  if (
    !Number.isFinite(originalWidth) ||
    !Number.isFinite(originalHeight) ||
    originalWidth <= 0 ||
    originalHeight <= 0
  ) {
    throw new Error('Image has invalid dimensions')
  }

  const maxDimension = highResolution ? HIGH_RESOLUTION_UPLOAD_MAX_DIMENSION : MODEL_IMAGE_MAX_DIMENSION
  let scale = Math.min(1, maxDimension / originalWidth, maxDimension / originalHeight)
  let width = Math.max(1, Math.floor(originalWidth * scale))
  let height = Math.max(1, Math.floor(originalHeight * scale))

  // OpenAI high-resolution inputs should keep their short side at or below 768px.
  const maxShortDimension = 768
  const shortDimension = Math.min(width, height)
  if (!highResolution && shortDimension > maxShortDimension) {
    scale = maxShortDimension / shortDimension
    width = Math.max(1, Math.floor(width * scale))
    height = Math.max(1, Math.floor(height * scale))
  }
  return { width, height }
}

export interface ImageResizeOptions {
  outputType?: 'image/jpeg' | 'image/png' | 'image/webp'
  quality?: number
  /** Opt-in detail-preserving dimensions. Explicit size, when supplied, takes precedence. */
  highResolution?: boolean
  /** Exact output size; defaults to the model upload size from `calculateImageResizeSize`. */
  size?: { width: number; height: number }
}

export async function getImageBase64AndResize(file: File, options: ImageResizeOptions = {}) {
  if (!file.type.startsWith('image/')) {
    throw new Error('file is not an image')
  }
  // Claude: To improve time-to-first-token, we recommend resizing images to no more than 1.15 megapixels (and within 1568 pixels in both dimensions).
  // https://docs.anthropic.com/en/docs/build-with-claude/vision
  return new Promise<string>((resolve, reject) => {
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      reject(new Error('cannot get canvas context'))
      return
    }
    const img = new Image()
    const objectUrl = URL.createObjectURL(file)
    img.onload = () => {
      // 释放 object URL
      URL.revokeObjectURL(objectUrl)
      try {
        const resizeSize = options.size ?? calculateImageResizeSize(img.width, img.height, options.highResolution)
        // 设置canvas尺寸为缩放后的尺寸
        canvas.width = resizeSize.width
        canvas.height = resizeSize.height
        // 绘制缩放后的图片
        ctx.drawImage(img, 0, 0, resizeSize.width, resizeSize.height)
        // Callers may request a bounded lossy format; user-upload behavior keeps the legacy default.
        const outputType = options.outputType ?? (file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png')
        const quality = options.quality ?? (outputType === 'image/jpeg' ? 0.9 : 1)
        const base64 = canvas.toDataURL(outputType, quality)
        if (!base64.startsWith('data:image/')) {
          throw new Error('Image is too large to encode')
        }
        resolve(base64)
      } catch (error) {
        reject(error)
      }
    }
    img.onerror = (error) => {
      // 发生错误时也要释放 object URL
      URL.revokeObjectURL(objectUrl)
      reject(error)
    }
    img.src = objectUrl
  })
}

/** Only newly attached JPEG/PNG images opt in. Keep the usual canvas re-encode
 * (including metadata removal), model compatibility default and tool paths unchanged.
 */
export async function getChatUploadImageDataUrl(file: File, highResolution = false): Promise<string> {
  if (!highResolution || (file.type !== 'image/jpeg' && file.type !== 'image/png')) {
    return getImageBase64AndResize(file)
  }

  // Bound the original decode before allocating a canvas; the output limit alone
  // would not prevent a small compressed image from expanding into a huge bitmap.
  if (file.size > HIGH_RESOLUTION_UPLOAD_MAX_SOURCE_BYTES) {
    throw new Error('High-resolution image input must be 20 MB or smaller')
  }
  const bounds = readRasterImageBounds(new Uint8Array(await file.arrayBuffer()), file.type)
  if (
    !bounds ||
    bounds.maxWidth > HIGH_RESOLUTION_UPLOAD_MAX_SOURCE_DIMENSION ||
    bounds.maxHeight > HIGH_RESOLUTION_UPLOAD_MAX_SOURCE_DIMENSION ||
    bounds.maxPixels > HIGH_RESOLUTION_UPLOAD_MAX_SOURCE_PIXELS
  ) {
    throw new Error('Invalid or oversized high-resolution image')
  }
  const dataUrl = await getImageBase64AndResize(file, {
    highResolution: true,
    quality: file.type === 'image/jpeg' ? 0.95 : 1,
  })
  const encoded = dataUrl.length - dataUrl.indexOf(',') - 1
  const padding = dataUrl.endsWith('==') ? 2 : dataUrl.endsWith('=') ? 1 : 0
  if ((encoded * 3) / 4 - padding > HIGH_RESOLUTION_UPLOAD_MAX_BYTES) {
    throw new Error('Encoded high-resolution image exceeds 10 MB; resize it or turn off high-resolution uploads')
  }
  return dataUrl
}

export const resizeImageDataUrl: ResizeImageDataUrl = async (dataUrl, size) => {
  const blob = await fetch(dataUrl).then((response) => response.blob())
  return getImageBase64AndResize(new File([blob], 'image', { type: blob.type }), {
    size,
    outputType: 'image/webp',
    quality: 0.85,
  })
}

export function svgCodeToBase64(svgCode: string) {
  return 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svgCode)))
}

/**
 * Serializes an SVG colored by page stylesheets and CSS variables into standalone code, which an
 * image cannot read: every element's computed fill and stroke are inlined, and `background` is painted
 * under the content so light text stays readable when the image is shown on a light backdrop.
 */
export function serializeStyledSvg(svg: SVGSVGElement, background: string): string {
  const copy = svg.cloneNode(true) as SVGSVGElement
  const sources = [svg, ...Array.from(svg.querySelectorAll<SVGElement>('*'))]
  const targets = [copy, ...Array.from(copy.querySelectorAll<SVGElement>('*'))]
  sources.forEach((source, i) => {
    const { fill, stroke } = getComputedStyle(source)
    targets[i].style.setProperty('fill', fill)
    targets[i].style.setProperty('stroke', stroke)
  })
  const [x, y, width, height] = (svg.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/)
  const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
  for (const [name, value] of Object.entries({ x, y, width, height, fill: background })) {
    if (value) {
      rect.setAttribute(name, value)
    }
  }
  copy.prepend(rect)
  return new XMLSerializer().serializeToString(copy)
}

export interface SvgRasterizeOptions {
  /** Maximum width or height of the allocated output canvas. */
  maxOutputDimension?: number
  /** Maximum width × height of the allocated output canvas; defaults to the smallest mobile WebView limit. */
  maxOutputArea?: number
  /** Restrict SVG content to elements and references that cannot load nested resources. */
  strictResourceIsolation?: boolean
}

/**
 * iOS 17 WebKit refuses to allocate a canvas over 4096 × 4096 pixels of area and returns an empty image
 * instead of throwing; iOS 18 doubled each side and Android WebView allows 16384 × 16384. Staying inside
 * the smallest limit keeps exports working on every supported device.
 */
export const MAX_CANVAS_AREA = 4096 * 4096
const CHROMIUM_MAX_CANVAS_SIDE = 65_535

export function calculateSvgRasterSize(
  sourceWidth: number,
  sourceHeight: number,
  options: SvgRasterizeOptions = {}
): { width: number; height: number } {
  if (!Number.isFinite(sourceWidth) || !Number.isFinite(sourceHeight) || sourceWidth <= 0 || sourceHeight <= 0) {
    throw new Error('SVG has invalid dimensions')
  }
  const maxOutputDimension = options.maxOutputDimension ?? CHROMIUM_MAX_CANVAS_SIDE
  const maxOutputArea = options.maxOutputArea ?? MAX_CANVAS_AREA
  if (
    Number.isNaN(maxOutputDimension) ||
    maxOutputDimension <= 0 ||
    Number.isNaN(maxOutputArea) ||
    maxOutputArea <= 0
  ) {
    throw new Error('SVG raster limit must be positive')
  }
  const scale = Math.min(
    2,
    maxOutputDimension / sourceWidth,
    maxOutputDimension / sourceHeight,
    Math.sqrt(maxOutputArea / (sourceWidth * sourceHeight))
  )
  return {
    width: Math.max(1, Math.floor(sourceWidth * scale)),
    height: Math.max(1, Math.floor(sourceHeight * scale)),
  }
}

function parseSvgDataUrl(svgDataUrl: string): Document {
  const separatorIndex = svgDataUrl.indexOf(',')
  if (separatorIndex < 0 || !svgDataUrl.slice(0, separatorIndex).endsWith(';base64')) {
    throw new Error('SVG must be a base64 data URL')
  }
  const svgCode = atob(svgDataUrl.slice(separatorIndex + 1))
  if (/<!doctype|<\?xml-stylesheet/i.test(svgCode)) {
    throw new Error('SVG external document declarations are not supported')
  }
  const svgDoc = new DOMParser().parseFromString(svgCode, 'image/svg+xml')
  if (svgDoc.getElementsByTagName('parsererror').length > 0) {
    throw new Error('SVG is not valid XML')
  }
  return svgDoc
}

const SAFE_SVG_ELEMENT_NAMES = new Set([
  'a',
  'circle',
  'clippath',
  'defs',
  'desc',
  'ellipse',
  'feblend',
  'fecolormatrix',
  'fecomponenttransfer',
  'fecomposite',
  'feconvolvematrix',
  'fediffuselighting',
  'fedisplacementmap',
  'fedistantlight',
  'fedropshadow',
  'feflood',
  'fefunca',
  'fefuncb',
  'fefuncg',
  'fefuncr',
  'fegaussianblur',
  'femerge',
  'femergenode',
  'femorphology',
  'feoffset',
  'fepointlight',
  'fespecularlighting',
  'fespotlight',
  'fetile',
  'feturbulence',
  'filter',
  'g',
  'line',
  'lineargradient',
  'marker',
  'mask',
  'path',
  'pattern',
  'polygon',
  'polyline',
  'radialgradient',
  'rect',
  'stop',
  'style',
  'svg',
  'switch',
  'symbol',
  'text',
  'textpath',
  'title',
  'tspan',
  'use',
  'view',
])
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'
const XMLNS_NAMESPACE = 'http://www.w3.org/2000/xmlns/'
const RESOURCE_ATTRIBUTE_NAMES = new Set(['background', 'data', 'href', 'poster', 'src'])

function hasUnsafeSvgResourceValue(value: string): boolean {
  if (/\\|\/\*|@import|(?:data|blob|file|https?|javascript):|(?:image|image-set|cross-fade)\s*\(/i.test(value)) {
    return true
  }
  const withoutLocalReferences = value.replace(/url\s*\(\s*(['"]?)#[^\s)'"\\]+\1\s*\)/gi, '')
  return /url\s*\(/i.test(withoutLocalReferences)
}

/** Enforce a strict subset that cannot load nested documents, rasters, or stylesheets. */
export function svgHasUnsafeResources(svgDoc: Pick<Document, 'getElementsByTagName'>): boolean {
  for (const element of Array.from(svgDoc.getElementsByTagName('*'))) {
    const namespace = element.namespaceURI
    const elementName = element.localName.toLowerCase()
    if (
      (namespace !== null && namespace !== '' && namespace !== SVG_NAMESPACE) ||
      !SAFE_SVG_ELEMENT_NAMES.has(elementName)
    ) {
      return true
    }
    if (elementName === 'style' && hasUnsafeSvgResourceValue(element.textContent ?? '')) return true

    for (const attribute of Array.from(element.attributes)) {
      if (
        attribute.namespaceURI === XMLNS_NAMESPACE ||
        attribute.name === 'xmlns' ||
        attribute.name.startsWith('xmlns:')
      ) {
        continue
      }
      const attributeName = attribute.localName.toLowerCase()
      const value = attribute.value.trim()
      if (attributeName.startsWith('on') || hasUnsafeSvgResourceValue(value)) return true
      if (RESOURCE_ATTRIBUTE_NAMES.has(attributeName) && !/^#[^\s]+$/.test(value)) return true
    }
  }
  return false
}

export async function svgToPngBase64(svgBase64: string, options: SvgRasterizeOptions = {}): Promise<string> {
  const svgDoc = parseSvgDataUrl(svgBase64)
  if (options.strictResourceIsolation && svgHasUnsafeResources(svgDoc)) {
    throw new Error('SVG contains resources that are not supported for safe rasterization')
  }

  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      let width = img.width
      let height = img.height
      try {
        const svgElement = svgDoc.documentElement
        const viewBox = svgElement.getAttribute('viewBox')
        if (viewBox) {
          const items = viewBox.split(/[\s,]+/)
          if (items.length === 4) {
            const [, , viewBoxWidth, viewBoxHeight] = items.map((item) => parseFloat(item))
            if (viewBoxWidth && viewBoxHeight) {
              // 检查NaN
              width = Math.max(viewBoxWidth, img.width)
              height = Math.max(viewBoxHeight, img.height)
              // console.log('viewBoxWidth', viewBoxWidth, 'viewBoxHeight', viewBoxHeight)
            }
          }
        }
      } catch (e) {
        console.error(e)
      }
      // console.log('img.width', img.width, 'img.height', img.height)
      // console.log('width', width, 'height', height)

      let rasterSize: { width: number; height: number }
      try {
        rasterSize = calculateSvgRasterSize(width, height, options)
      } catch (error) {
        reject(error)
        return
      }
      const canvas = document.createElement('canvas')
      canvas.width = rasterSize.width
      canvas.height = rasterSize.height
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        reject(new Error('cannot get canvas context'))
        return
      }
      ctx.drawImage(img, 0, 0, rasterSize.width, rasterSize.height)
      try {
        const pngBase64 = canvas.toDataURL('image/png', 1.0) // 使用最高质量设置
        // Browsers hand back "data:," instead of throwing when the canvas exceeds their size limit.
        if (!pngBase64.startsWith('data:image/png')) {
          reject(new Error(`SVG is too large to rasterize (${rasterSize.width}x${rasterSize.height})`))
          return
        }
        resolve(pngBase64)
      } catch (error) {
        reject(error)
      }
    }
    img.onerror = (error) => {
      reject(error)
    }
    img.src = svgBase64
  })
}
