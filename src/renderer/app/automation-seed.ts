import type { Settings } from '@shared/types'
import storage from '@/storage'

const automationEnabled = process.env.CHATBOX_MOBILE_AUTOMATION === '1'

export type AutomationSeed = {
  settings?: Settings
  onboarding?: { completed: boolean }
}

declare global {
  interface Window {
    __CHATBOX_AUTOMATION_SEED__?: AutomationSeed
    /** Test-only. The mobile harness calls this before reload; WebView reloads do not re-run init scripts. */
    __CHATBOX_APPLY_AUTOMATION_SEED__?: (seed: AutomationSeed) => Promise<void>
  }
}

/** localStorage key the mobile harness writes before reload. Keep in sync with the fixture. */
export const AUTOMATION_SEED_STORAGE_KEY = '__CHATBOX_AUTOMATION_SEED__'

function readStoredAutomationSeed(): AutomationSeed | undefined {
  try {
    const raw = localStorage.getItem(AUTOMATION_SEED_STORAGE_KEY)
    if (!raw) return undefined
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return undefined
    return parsed as AutomationSeed
  } catch {
    return undefined
  }
}

function seedHasPayload(seed: AutomationSeed | undefined): seed is AutomationSeed {
  return !!seed && typeof seed === 'object' && (seed.settings != null || seed.onboarding != null)
}

/** Writes mock settings over whatever the previous test stored. */
export async function applyAutomationSeed(seed: AutomationSeed | undefined): Promise<void> {
  if (!automationEnabled || !seedHasPayload(seed)) return
  if (seed.settings) {
    await storage.setItemNow('settings', seed.settings)
  }
  if (seed.onboarding) {
    await storage.setItemNow('onboarding', seed.onboarding)
  }
}

if (automationEnabled && typeof window !== 'undefined') {
  window.__CHATBOX_APPLY_AUTOMATION_SEED__ = applyAutomationSeed
}

/**
 * Test-only: persist a seed written by the mobile Playwright harness before
 * settings/onboarding hydrate. Production never sets this window field.
 * Android WebView reloads do not re-run the Playwright init script, so the
 * harness also leaves the same payload in localStorage. A window value with
 * no settings must not hide that payload.
 */
export async function applyAutomationSeedIfPresent(): Promise<void> {
  if (!automationEnabled) return
  const fromWindow = window.__CHATBOX_AUTOMATION_SEED__
  window.__CHATBOX_AUTOMATION_SEED__ = undefined
  const seed = seedHasPayload(fromWindow) ? fromWindow : readStoredAutomationSeed()
  localStorage.removeItem(AUTOMATION_SEED_STORAGE_KEY)
  await applyAutomationSeed(seed)
}
