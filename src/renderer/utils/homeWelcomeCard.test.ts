import { describe, expect, it } from 'vitest'

import { getHomeWelcomeCardMode } from './homeWelcomeCard'

describe('getHomeWelcomeCardMode in the open build (CHATBOX_AI_ENABLED=false)', () => {
  it('never shows the Chatbox AI login/license welcome card on first launch', () => {
    const base = { providerCount: 0, isLoggedIn: false, hasLicense: false, hasExpiredLicense: false }
    expect(getHomeWelcomeCardMode(base)).toBe('none')
    expect(getHomeWelcomeCardMode({ ...base, hideForStoreReview: false })).toBe('none')
  })

  it('returns "none" once a provider or license exists', () => {
    expect(
      getHomeWelcomeCardMode({ providerCount: 1, isLoggedIn: false, hasLicense: false, hasExpiredLicense: false })
    ).toBe('none')
    expect(
      getHomeWelcomeCardMode({ providerCount: 0, isLoggedIn: true, hasLicense: true, hasExpiredLicense: false })
    ).toBe('none')
  })
})
