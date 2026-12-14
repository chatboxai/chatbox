import { describe, expect, it } from 'vitest'
import {
  computeDraggedFloatingBounds,
  computeFloatingChatBounds,
  computeResizedFloatingBounds,
  FLOATING_CHAT_GUTTER,
  FLOATING_CHAT_MARGIN,
  FLOATING_CHAT_MAX_HEIGHT,
  FLOATING_CHAT_MAX_WIDTH,
  FLOATING_CHAT_MIN_HEIGHT,
  FLOATING_CHAT_MIN_WIDTH,
  FLOATING_CHAT_RESIZE_MIN_CARD_WIDTH,
  FLOATING_CHAT_WIDTH_RATIO,
  placementFromResizedBounds,
  snapDraggedFloatingPlacement,
} from './floating-overlay'

describe('computeFloatingChatBounds', () => {
  it('scales proportionally with page width and anchors inside the bottom-right corner by default', () => {
    const laptop = computeFloatingChatBounds({ x: 0, y: 112, width: 1280, height: 688 })
    const expectedLaptopWidth = Math.round(1280 * FLOATING_CHAT_WIDTH_RATIO)
    expect(laptop).toEqual({
      x: 1280 - expectedLaptopWidth - FLOATING_CHAT_MARGIN,
      y: 112 + 688 - FLOATING_CHAT_MIN_HEIGHT - FLOATING_CHAT_MARGIN,
      width: expectedLaptopWidth,
      height: FLOATING_CHAT_MIN_HEIGHT,
    })

    const desktop = computeFloatingChatBounds({ x: 0, y: 112, width: 1920, height: 968 })
    expect(desktop.width).toBe(Math.round(1920 * FLOATING_CHAT_WIDTH_RATIO))
    expect(desktop.width).toBeGreaterThan(laptop.width)

    const ultrawide = computeFloatingChatBounds({ x: 0, y: 112, width: 2560, height: 1200 })
    expect(ultrawide.width).toBe(FLOATING_CHAT_MAX_WIDTH)

    const compactDesktop = computeFloatingChatBounds({ x: 0, y: 112, width: 960, height: 688 })
    expect(compactDesktop.width).toBe(FLOATING_CHAT_MIN_WIDTH)
  })

  it('grows upward when bottom-snapped and downward when top-snapped', () => {
    const page = { x: 0, y: 112, width: 1280, height: 688 }
    const bottomCompact = computeFloatingChatBounds(page, FLOATING_CHAT_MIN_HEIGHT, {
      verticalSnap: 'bottom',
      horizontalRatio: 1,
      customWidth: null,
    })
    const bottomTall = computeFloatingChatBounds(page, 180, {
      verticalSnap: 'bottom',
      horizontalRatio: 1,
      customWidth: null,
    })
    expect(bottomTall.y + bottomTall.height).toBe(bottomCompact.y + bottomCompact.height)

    const topCompact = computeFloatingChatBounds(page, FLOATING_CHAT_MIN_HEIGHT, {
      verticalSnap: 'top',
      horizontalRatio: 0.5,
      customWidth: null,
    })
    const topTall = computeFloatingChatBounds(page, 180, {
      verticalSnap: 'top',
      horizontalRatio: 0.5,
      customWidth: null,
    })
    expect(topCompact.y).toBe(page.y + FLOATING_CHAT_MARGIN)
    expect(topTall.y).toBe(topCompact.y)
    expect(topTall.height).toBe(180)
  })

  it('clamps width and height cleanly on narrow or short viewports', () => {
    const bounds = computeFloatingChatBounds({ x: 20, y: 80, width: 320, height: 220 }, 500)
    expect(bounds.width).toBe(320 - FLOATING_CHAT_MARGIN * 2)
    expect(bounds.height).toBe(Math.min(FLOATING_CHAT_MAX_HEIGHT, 220 - FLOATING_CHAT_MARGIN * 2))
    expect(bounds.x).toBeGreaterThanOrEqual(20)
    expect(bounds.y).toBeGreaterThanOrEqual(80)
  })

  it('drags within browser bounds and auto-snaps vertically to top or bottom edge', () => {
    const page = { x: 0, y: 112, width: 1280, height: 688 }
    const anchor = computeFloatingChatBounds(page)
    const draggedUp = computeDraggedFloatingBounds(page, anchor, -300, -500)
    expect(draggedUp.y).toBeLessThan(page.y + page.height / 2)
    const topSnapped = snapDraggedFloatingPlacement(page, draggedUp, null)
    expect(topSnapped.verticalSnap).toBe('top')
    expect(topSnapped.horizontalRatio).toBeGreaterThan(0)
    expect(topSnapped.horizontalRatio).toBeLessThan(1)

    const draggedNearLeftBottom = computeDraggedFloatingBounds(page, anchor, -1200, 100)
    expect(draggedNearLeftBottom.x).toBe(page.x + FLOATING_CHAT_MARGIN)
    const bottomLeftSnapped = snapDraggedFloatingPlacement(page, draggedNearLeftBottom, 520)
    expect(bottomLeftSnapped).toEqual({
      verticalSnap: 'bottom',
      horizontalRatio: 0,
      customWidth: 520,
    })
  })

  it('resizes from left and right edges while keeping the opposite edge anchored', () => {
    const page = { x: 0, y: 112, width: 1280, height: 688 }
    const anchor = computeFloatingChatBounds(page)
    const widenedLeft = computeResizedFloatingBounds(page, anchor, 'left', -140)
    expect(widenedLeft.width).toBe(anchor.width + 140)
    expect(widenedLeft.x + widenedLeft.width).toBe(anchor.x + anchor.width)

    const placement = placementFromResizedBounds(page, widenedLeft, 'bottom')
    expect(placement.customWidth).toBe(widenedLeft.width - FLOATING_CHAT_GUTTER * 2)
    const recomputed = computeFloatingChatBounds(page, FLOATING_CHAT_MIN_HEIGHT, placement)
    expect(recomputed).toEqual(widenedLeft)

    const centeredAnchor = computeFloatingChatBounds(page, FLOATING_CHAT_MIN_HEIGHT, {
      verticalSnap: 'top',
      horizontalRatio: 0.25,
      customWidth: null,
    })
    const widenedRight = computeResizedFloatingBounds(page, centeredAnchor, 'right', 160)
    expect(widenedRight.x).toBe(centeredAnchor.x)
    expect(widenedRight.width).toBe(centeredAnchor.width + 160)

    const shrunkMin = computeResizedFloatingBounds(page, centeredAnchor, 'right', -900)
    expect(shrunkMin.width).toBe(FLOATING_CHAT_RESIZE_MIN_CARD_WIDTH + FLOATING_CHAT_GUTTER * 2)
  })
})
