import { describe, expect, test, vi } from 'vitest'

vi.mock('@/hooks/useProviders', () => ({ useProviders: vi.fn() }))
vi.mock('@/hooks/useVersion', () => ({ default: vi.fn() }))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: vi.fn() }))
vi.mock('@/platform', () => ({ default: { type: 'web' } }))

import platform from '@/platform'
import { getSettingsNavGroups, SETTINGS_SEARCH_ENTRIES } from './settingsNav'

describe('Settings search entries', () => {
  test('finds the message info row by its model name item', () => {
    expect(SETTINGS_SEARCH_ENTRIES).toContainEqual({ page: 'chat', id: 'message-meta', label: 'Model name' })
  })

  test('gives every entry a distinct result key', () => {
    const keys = SETTINGS_SEARCH_ENTRIES.map((entry) => `${entry.page}:${entry.id}:${entry.label}`)
    expect(new Set(keys).size).toBe(keys.length)
  })
})

describe('Audio file transcription settings', () => {
  test.each([
    ['web', 1],
    ['desktop', 1],
    ['mobile', 0],
  ] as const)('shows the page only on supported platforms (%s)', (type, count) => {
    const original = platform.type
    try {
      Object.assign(platform, { type })
      const pages = getSettingsNavGroups().flatMap((group) => group.items)
      expect(pages.filter((page) => page.key === 'speech-to-text')).toHaveLength(count)
    } finally {
      Object.assign(platform, { type: original })
    }
  })
})
