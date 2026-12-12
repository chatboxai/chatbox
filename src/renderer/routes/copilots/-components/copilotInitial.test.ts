import { describe, expect, it } from 'vitest'
import { copilotInitial } from './copilotInitial'

describe('copilotInitial', () => {
  it('uppercases the first letter and skips leading spaces', () => {
    expect(copilotInitial('  weekly report')).toBe('W')
    expect(copilotInitial('周报整理')).toBe('周')
  })

  it('keeps emoji and emoji sequences whole', () => {
    expect(copilotInitial('🧑‍💻 Code reviewer')).toBe('🧑‍💻')
    expect(copilotInitial('😀 Joker')).toBe('😀')
  })

  it('returns an empty string for a blank name', () => {
    expect(copilotInitial('   ')).toBe('')
  })
})
