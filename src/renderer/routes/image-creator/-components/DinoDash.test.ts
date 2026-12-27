import { describe, expect, it } from 'vitest'
import { clearableWidth, jumpVelocity, obstacleLetters, stepJump } from './DinoDash'

describe('obstacleLetters', () => {
  it('spells the app name with a word after it each time, starting with ChatboxAI', () => {
    const text = obstacleLetters(() => 0.99).join('')
    expect(text.startsWith('ChatboxAI')).toBe(true)
    expect(text.split('Chatbox')).toEqual(['', 'AI', 'Dream', 'Dream', 'Dream', 'Dream', 'Dream'])
  })
})

describe('clearableWidth', () => {
  // A jump run through the game's own frame step at 60fps.
  const airtimeAbove = (clearance: number) => {
    const dino = { y: 0, vy: jumpVelocity }
    let above = 0
    for (let step = 0; step < 200; step += 1) {
      stepJump(dino, 16)
      if (dino.y >= clearance) above += 16
      if (!dino.y) break
    }
    return above
  }

  // Glyphs are drawn at 40px, so obstacles stay well under 60px tall.
  it('never allows a run wider than a frame-by-frame jump clears', () => {
    for (const height of [20, 30, 40, 50, 60]) {
      for (const speed of [0.36, 0.5, 0.8]) {
        expect(clearableWidth(height, speed)).toBeLessThanOrEqual(airtimeAbove(height - 4) * speed - 10)
      }
    }
  })

  it('is zero for anything above the jump peak', () => {
    expect(clearableWidth(100, 0.5)).toBe(0)
  })
})
