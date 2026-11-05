import { afterEach, describe, expect, it } from 'vitest'

import { captureRendererDevLaunchOptions, resetRendererDevLaunchOptions } from './dev-launch'
import { getHomeWelcomeCardMode } from './homeWelcomeCard'

describe('getHomeWelcomeCardMode in clean screenshot mode', () => {
  afterEach(() => {
    resetRendererDevLaunchOptions()
  })

  const loggedOut = { providerCount: 0, isLoggedIn: false, hasLicense: false, hasExpiredLicense: false }

  it('hides the login card in a skip-guide launch', () => {
    captureRendererDevLaunchOptions({ hash: '#/?skipGuide=1', search: '' })
    expect(getHomeWelcomeCardMode(loggedOut)).toBe('none')
  })

  it('keeps the login card when the launch keeps tips', () => {
    captureRendererDevLaunchOptions({ hash: '#/?skipGuide=1&showTips=1', search: '' })
    expect(getHomeWelcomeCardMode(loggedOut)).toBe('login')
  })
})

describe('getHomeWelcomeCardMode', () => {
  it('returns "none" when providerCount > 0', () => {
    expect(
      getHomeWelcomeCardMode({
        providerCount: 1,
        isLoggedIn: false,
        hasLicense: false,
        hasExpiredLicense: false,
      })
    ).toBe('none')
  })

  it('returns "none" when hasLicense is true (even if not logged in)', () => {
    expect(
      getHomeWelcomeCardMode({
        providerCount: 0,
        isLoggedIn: false,
        hasLicense: true,
        hasExpiredLicense: false,
      })
    ).toBe('none')
  })

  it('returns "no-license" when logged in but no license and no providers', () => {
    expect(
      getHomeWelcomeCardMode({
        providerCount: 0,
        isLoggedIn: true,
        hasLicense: false,
        hasExpiredLicense: false,
      })
    ).toBe('no-license')
  })

  it('returns "expired-license" when logged in, no license, and hasExpiredLicense is true', () => {
    expect(
      getHomeWelcomeCardMode({
        providerCount: 0,
        isLoggedIn: true,
        hasLicense: false,
        hasExpiredLicense: true,
      })
    ).toBe('expired-license')
  })

  it('returns "login" when not logged in, no license, no providers', () => {
    expect(
      getHomeWelcomeCardMode({
        providerCount: 0,
        isLoggedIn: false,
        hasLicense: false,
        hasExpiredLicense: false,
      })
    ).toBe('login')
  })

  it('returns "none" during store review even when login card would otherwise show', () => {
    expect(
      getHomeWelcomeCardMode({
        providerCount: 0,
        isLoggedIn: false,
        hasLicense: false,
        hasExpiredLicense: false,
        hideForStoreReview: true,
      })
    ).toBe('none')
  })
})
