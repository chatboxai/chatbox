import { describe, expect, it } from 'vitest'
import {
  getQaWindowPlacementMode,
  QA_WINDOW_EDGE_PX,
  QA_WINDOW_HEIGHT,
  QA_WINDOW_WIDTH,
  resolveQaWindowBounds,
} from './qa-window'

const primary = { id: 1, workArea: { x: 0, y: 0, width: 1440, height: 900 } }
const secondary = { id: 2, workArea: { x: 1440, y: 0, width: 1920, height: 1080 } }
const upper = { id: 3, workArea: { x: 0, y: 0, width: 1440, height: 900 } }
const lower = { id: 4, workArea: { x: 0, y: 900, width: 1440, height: 900 } }

describe('getQaWindowPlacementMode', () => {
  it('parks by default and only centers on an explicit value', () => {
    expect(getQaWindowPlacementMode({})).toBe('park')
    expect(getQaWindowPlacementMode({ CHATBOX_QA_WINDOW: 'park' })).toBe('park')
    expect(getQaWindowPlacementMode({ CHATBOX_QA_WINDOW: 'hide' })).toBe('park')
    expect(getQaWindowPlacementMode({ CHATBOX_QA_WINDOW: '1' })).toBe('park')
    expect(getQaWindowPlacementMode({ CHATBOX_QA_WINDOW: 'center' })).toBe('center')
  })
})

describe('resolveQaWindowBounds', () => {
  it.each([
    { x: 100, y: 100 },
    { x: 1600, y: 100 },
    { x: -100, y: -100 },
  ])('parks the right-hand screen at its bottom-right with cursor at %j', (cursor) => {
    for (const displays of [
      [primary, secondary],
      [secondary, primary],
    ]) {
      expect(resolveQaWindowBounds({ displays, cursor, mode: 'park' })).toEqual({
        x: secondary.workArea.x + secondary.workArea.width - QA_WINDOW_EDGE_PX,
        y: secondary.workArea.y + secondary.workArea.height - QA_WINDOW_EDGE_PX,
        width: QA_WINDOW_WIDTH,
        height: QA_WINDOW_HEIGHT,
      })
    }
  })

  it.each([
    { x: 100, y: 100 },
    { x: 100, y: 1000 },
  ])('parks the lower screen at its bottom-right with cursor at %j', (cursor) => {
    for (const displays of [
      [upper, lower],
      [lower, upper],
    ]) {
      expect(resolveQaWindowBounds({ displays, cursor, mode: 'park' })).toEqual({
        x: lower.workArea.x + lower.workArea.width - QA_WINDOW_EDGE_PX,
        y: lower.workArea.y + lower.workArea.height - QA_WINDOW_EDGE_PX,
        width: QA_WINDOW_WIDTH,
        height: QA_WINDOW_HEIGHT,
      })
    }
  })

  it('uses the lower display when the upper display is wider and horizontally offset', () => {
    const widerUpper = { id: 5, workArea: { x: -200, y: -1080, width: 2560, height: 1050 } }
    expect(
      resolveQaWindowBounds({ displays: [widerUpper, primary], cursor: { x: 2000, y: -900 }, mode: 'park' })
    ).toEqual({
      x: primary.workArea.x + primary.workArea.width - QA_WINDOW_EDGE_PX,
      y: primary.workArea.y + primary.workArea.height - QA_WINDOW_EDGE_PX,
      width: QA_WINDOW_WIDTH,
      height: QA_WINDOW_HEIGHT,
    })
  })

  it('chooses the bottom of the rightmost column across three displays', () => {
    const rightUpper = { id: 6, workArea: { x: 1440, y: -1080, width: 1920, height: 1050 } }
    expect(
      resolveQaWindowBounds({ displays: [rightUpper, primary, secondary], cursor: { x: 100, y: 100 }, mode: 'park' })
    ).toEqual({
      x: secondary.workArea.x + secondary.workArea.width - QA_WINDOW_EDGE_PX,
      y: secondary.workArea.y + secondary.workArea.height - QA_WINDOW_EDGE_PX,
      width: QA_WINDOW_WIDTH,
      height: QA_WINDOW_HEIGHT,
    })
  })

  it('supports screens left of the primary origin and preserves the visible edge after resizing', () => {
    const left = { id: 7, workArea: { x: -1920, y: -1080, width: 1920, height: 1040 } }
    const right = { id: 8, workArea: { x: 0, y: -1080, width: 1440, height: 1040 } }
    expect(
      resolveQaWindowBounds({
        displays: [left, right],
        cursor: { x: -1000, y: -900 },
        mode: 'park',
        width: 390,
        height: 780,
      })
    ).toEqual({
      x: right.workArea.x + right.workArea.width - QA_WINDOW_EDGE_PX,
      y: right.workArea.y + right.workArea.height - QA_WINDOW_EDGE_PX,
      width: 390,
      height: 780,
    })
  })

  it('parks on the only display when there is no other screen', () => {
    expect(resolveQaWindowBounds({ displays: [primary], mode: 'park' })).toEqual({
      x: primary.workArea.x + primary.workArea.width - QA_WINDOW_EDGE_PX,
      y: primary.workArea.y + primary.workArea.height - QA_WINDOW_EDGE_PX,
      width: QA_WINDOW_WIDTH,
      height: QA_WINDOW_HEIGHT,
    })
  })

  it('keeps fallback dimensions when no displays are reported', () => {
    expect(resolveQaWindowBounds({ displays: [], mode: 'park', width: 560, height: 780 })).toEqual({
      x: 0,
      y: 0,
      width: 560,
      height: 780,
    })
  })

  it('centers on the other display when observation mode is requested', () => {
    expect(
      resolveQaWindowBounds({
        displays: [primary, secondary],
        cursor: { x: 100, y: 100 },
        mode: 'center',
      })
    ).toEqual({
      x: 1760,
      y: 140,
      width: QA_WINDOW_WIDTH,
      height: QA_WINDOW_HEIGHT,
    })
  })
})
