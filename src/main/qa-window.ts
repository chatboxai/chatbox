export const QA_WINDOW_WIDTH = 1280
export const QA_WINDOW_HEIGHT = 800
export const QA_WINDOW_EDGE_PX = 64

export type QaWindowPlacementMode = 'park' | 'center'

export type QaDisplayWorkArea = {
  id: number
  workArea: { x: number; y: number; width: number; height: number }
}

export type QaWindowBounds = {
  x: number
  y: number
  width: number
  height: number
}

export function getQaWindowPlacementMode(env: { CHATBOX_QA_WINDOW?: string } = {}): QaWindowPlacementMode {
  const raw = (env.CHATBOX_QA_WINDOW || 'park').trim().toLowerCase()
  return raw === 'center' ? 'center' : 'park'
}

function pointInRect(point: { x: number; y: number }, rect: { x: number; y: number; width: number; height: number }) {
  return point.x >= rect.x && point.x < rect.x + rect.width && point.y >= rect.y && point.y < rect.y + rect.height
}

function displayForCursor(displays: QaDisplayWorkArea[], cursor: { x: number; y: number }) {
  return displays.find((display) => pointInRect(cursor, display.workArea)) ?? displays[0]
}

function parkingDisplay(displays: QaDisplayWorkArea[], cursorDisplay: QaDisplayWorkArea) {
  return displays.find((display) => display.id !== cursorDisplay.id) ?? cursorDisplay
}

function centeredBounds(area: QaDisplayWorkArea['workArea'], width: number, height: number): QaWindowBounds {
  const nextWidth = Math.min(width, area.width)
  const nextHeight = Math.min(height, area.height)
  return {
    x: area.x + Math.max(0, Math.floor((area.width - nextWidth) / 2)),
    y: area.y + Math.max(0, Math.floor((area.height - nextHeight) / 2)),
    width: nextWidth,
    height: nextHeight,
  }
}

function fixedParkingDisplay(displays: QaDisplayWorkArea[]) {
  // A vertically stacked screen is represented by the lowest display in that column.
  const bottomDisplays = displays.filter(
    ({ workArea: area }) =>
      !displays.some(({ workArea: other }) => {
        const overlapsHorizontally = Math.min(area.x + area.width, other.x + other.width) > Math.max(area.x, other.x)
        return overlapsHorizontally && other.y >= area.y + area.height
      })
  )
  return bottomDisplays.sort(
    (a, b) =>
      b.workArea.x + b.workArea.width - (a.workArea.x + a.workArea.width) ||
      b.workArea.y + b.workArea.height - (a.workArea.y + a.workArea.height)
  )[0]
}

type QaWindowPlacementInput = {
  displays: QaDisplayWorkArea[]
  width?: number
  height?: number
  edgePx?: number
} & ({ mode: 'park'; cursor?: { x: number; y: number } } | { mode: 'center'; cursor: { x: number; y: number } })

export function resolveQaWindowBounds(input: QaWindowPlacementInput): QaWindowBounds {
  const width = input.width ?? QA_WINDOW_WIDTH
  const height = input.height ?? QA_WINDOW_HEIGHT
  const edgePx = input.edgePx ?? QA_WINDOW_EDGE_PX
  const fallback: QaWindowBounds = { x: 0, y: 0, width, height }
  if (input.displays.length === 0) {
    return fallback
  }

  if (input.mode === 'center') {
    const cursorDisplay = displayForCursor(input.displays, input.cursor)
    const target = parkingDisplay(input.displays, cursorDisplay)
    return centeredBounds(target.workArea, width, height)
  }
  const target = fixedParkingDisplay(input.displays)
  if (!target) return fallback
  return {
    x: target.workArea.x + target.workArea.width - edgePx,
    y: target.workArea.y + target.workArea.height - edgePx,
    width,
    height,
  }
}
