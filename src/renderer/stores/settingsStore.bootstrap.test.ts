import { describe, expect, test, vi } from 'vitest'

describe('settings store bootstrap', () => {
  test('loads through the real platform module graph without reading an uninitialized binding', async () => {
    vi.resetModules()

    const [{ default: platform }, settings, { rendererApplication }] = await Promise.all([
      import('@/platform'),
      import('@/stores/settingsStore'),
      import('@/app/renderer-application'),
    ])

    expect(['test', 'web']).toContain(platform.type)
    expect(settings.settingsStore.getState().hydrationStatus).toBe('idle')

    rendererApplication.settingsEffects?.stop()
  })
})
