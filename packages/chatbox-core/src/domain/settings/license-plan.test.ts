import { describe, expect, it } from 'vitest'
import { hasPaidChatboxAIPlan, isChatboxAILowTierPlan, isChatboxAIPlanFree, isChatboxAIProPlan } from './license-plan'

describe('hasPaidChatboxAIPlan', () => {
  it('needs an activated license that is not the Free plan', () => {
    expect(hasPaidChatboxAIPlan({})).toBe(false)
    expect(hasPaidChatboxAIPlan({ licenseKey: '  ' })).toBe(false)
    expect(hasPaidChatboxAIPlan({ licenseKey: 'key', licenseDetail: { plan: 'free', name: 'Chatbox AI Free' } })).toBe(
      false
    )
    expect(hasPaidChatboxAIPlan({ licenseKey: 'key', licensePlanName: 'Chatbox AI Free' })).toBe(false)
    expect(hasPaidChatboxAIPlan({ licenseKey: 'key', licenseDetail: { plan: 'lite', name: 'Chatbox AI Lite' } })).toBe(
      true
    )
    expect(hasPaidChatboxAIPlan({ licenseKey: 'key', licenseDetail: { plan: 'pro', name: 'Chatbox AI Pro' } })).toBe(
      true
    )
    expect(hasPaidChatboxAIPlan({ licenseKey: 'key', licensePlanName: 'Chatbox AI Pro' })).toBe(true)
  })
})

describe('plan tiers', () => {
  it('uses the plan type when present and the legacy plan name otherwise', () => {
    expect(isChatboxAIPlanFree({ plan: 'free' })).toBe(true)
    expect(isChatboxAIPlanFree(undefined, 'Chatbox AI Free')).toBe(true)
    expect(isChatboxAIPlanFree({ plan: 'lite' })).toBe(false)
    expect(isChatboxAILowTierPlan({ plan: 'lite' })).toBe(true)
    expect(isChatboxAILowTierPlan(undefined)).toBe(true)
    expect(isChatboxAILowTierPlan({ plan: 'pro' })).toBe(false)
    expect(isChatboxAIProPlan({ plan: 'pro_plus' })).toBe(true)
    expect(isChatboxAIProPlan({ name: 'Chatbox AI Pro' })).toBe(true)
    expect(isChatboxAIProPlan({ name: 'Chatbox AI Lite' })).toBe(false)
  })
})
