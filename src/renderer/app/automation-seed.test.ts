import type { Settings } from '@shared/types'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { setItemNow } = vi.hoisted(() => ({ setItemNow: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/storage', () => ({ default: { setItemNow } }))

describe('mobile automation seed', () => {
  let values: Map<string, string>
  let local: { getItem: ReturnType<typeof vi.fn>; removeItem: ReturnType<typeof vi.fn> }

  beforeEach(() => {
    vi.resetModules()
    values = new Map()
    local = {
      getItem: vi.fn((key: string) => values.get(key) ?? null),
      removeItem: vi.fn((key: string) => values.delete(key)),
    }
    vi.stubGlobal('localStorage', local)
    vi.stubGlobal('window', {})
  })

  afterEach(() => {
    vi.clearAllMocks()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('does not expose or execute seed hooks in normal builds', async () => {
    vi.stubEnv('CHATBOX_MOBILE_AUTOMATION', '')
    const seed = await import('./automation-seed')
    await seed.applyAutomationSeed({ settings: { language: 'en' } as Settings })
    await seed.applyAutomationSeedIfPresent()
    expect(window.__CHATBOX_APPLY_AUTOMATION_SEED__).toBeUndefined()
    expect(setItemNow).not.toHaveBeenCalled()
    expect(local.getItem).not.toHaveBeenCalled()
    expect(local.removeItem).not.toHaveBeenCalled()
  })

  it('applies the stored payload when the QA window seed is empty', async () => {
    vi.stubEnv('CHATBOX_MOBILE_AUTOMATION', '1')
    const seed = await import('./automation-seed')
    window.__CHATBOX_AUTOMATION_SEED__ = {}
    values.set(
      seed.AUTOMATION_SEED_STORAGE_KEY,
      JSON.stringify({ settings: { language: 'en' }, onboarding: { completed: true } })
    )
    await seed.applyAutomationSeedIfPresent()
    expect(setItemNow.mock.calls).toEqual([
      ['settings', { language: 'en' }],
      ['onboarding', { completed: true }],
    ])
    expect(values.has(seed.AUTOMATION_SEED_STORAGE_KEY)).toBe(false)
    expect(window.__CHATBOX_AUTOMATION_SEED__).toBeUndefined()
  })

  it('uses the supplied QA window payload before a stored payload', async () => {
    vi.stubEnv('CHATBOX_MOBILE_AUTOMATION', '1')
    const seed = await import('./automation-seed')
    window.__CHATBOX_AUTOMATION_SEED__ = { onboarding: { completed: true } }
    values.set(seed.AUTOMATION_SEED_STORAGE_KEY, JSON.stringify({ onboarding: { completed: false } }))
    await seed.applyAutomationSeedIfPresent()
    expect(setItemNow).toHaveBeenCalledExactlyOnceWith('onboarding', { completed: true })
  })

  it('allows explicit reseeding and ignores invalid stored JSON', async () => {
    vi.stubEnv('CHATBOX_MOBILE_AUTOMATION', '1')
    const seed = await import('./automation-seed')
    values.set(seed.AUTOMATION_SEED_STORAGE_KEY, '{broken')
    await seed.applyAutomationSeedIfPresent()
    expect(setItemNow).not.toHaveBeenCalled()
    expect(window.__CHATBOX_APPLY_AUTOMATION_SEED__).toBeTypeOf('function')
    await window.__CHATBOX_APPLY_AUTOMATION_SEED__?.({ onboarding: { completed: false } })
    expect(setItemNow).toHaveBeenCalledExactlyOnceWith('onboarding', { completed: false })
  })
})
