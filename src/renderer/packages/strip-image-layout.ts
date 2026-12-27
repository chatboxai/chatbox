interface Size {
  width: number
  height: number
}

const MIN_STRIP_THICKNESS = 48
const PREVIEW_VIEWPORT_RATIO = 0.9
const PREVIEW_MIN_SCALE = 0.1
const PREVIEW_MAX_SCALE = 8

export function getMinStripScale({ width, height }: Size): number {
  return Math.min(1, MIN_STRIP_THICKNESS / Math.min(width, height))
}

export function getPreviewLayout(image: Size, viewport: Size) {
  const fitScale = Math.min(
    1,
    (viewport.width * PREVIEW_VIEWPORT_RATIO) / image.width,
    (viewport.height * PREVIEW_VIEWPORT_RATIO) / image.height
  )
  const layoutScale = Math.max(fitScale, getMinStripScale(image))
  const width = image.width * layoutScale
  const height = image.height * layoutScale
  const getStart = (viewportSide: number, side: number) =>
    Math.max((viewportSide * (1 - PREVIEW_VIEWPORT_RATIO)) / 2, (viewportSide - side) / 2)

  return {
    minScale: Math.min(PREVIEW_MIN_SCALE, fitScale / layoutScale),
    maxScale: Math.max(PREVIEW_MAX_SCALE, 1 / layoutScale),
    strip:
      layoutScale > fitScale
        ? { width, height, x: getStart(viewport.width, width), y: getStart(viewport.height, height) }
        : undefined,
  }
}
