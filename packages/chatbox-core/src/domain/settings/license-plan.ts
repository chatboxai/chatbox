/** A licence's plan as reported by the Chatbox API; legacy licences carry only a plan name. */
export type LicensePlanSource = { plan?: string; name?: string } | null | undefined

const LOW_TIER_PLANS = new Set(['free', 'lite'])
const PRO_PLANS = new Set(['pro', 'pro_plus'])

function legacyPlanName(detail: LicensePlanSource, fallbackPlanName?: string): string {
  return (detail?.name || fallbackPlanName || '').toLowerCase()
}

export function isChatboxAIPlanFree(detail?: LicensePlanSource, fallbackPlanName?: string): boolean {
  if (detail?.plan) return detail.plan === 'free'
  return legacyPlanName(detail, fallbackPlanName) === 'chatbox ai free'
}

export function isChatboxAILowTierPlan(detail?: LicensePlanSource, fallbackPlanName?: string): boolean {
  if (detail?.plan) return LOW_TIER_PLANS.has(detail.plan)
  const planName = legacyPlanName(detail, fallbackPlanName)
  return !planName || planName.includes('free') || planName.includes('lite')
}

export function isChatboxAIProPlan(detail?: LicensePlanSource, fallbackPlanName?: string): boolean {
  if (detail?.plan) return PRO_PLANS.has(detail.plan)
  const planName = legacyPlanName(detail, fallbackPlanName)
  return Boolean(planName) && !planName.includes('free') && !planName.includes('lite')
}

/** The license fields that tell whether the user has a paid Chatbox AI plan. */
export interface ChatboxAIPlanSettings {
  licenseKey?: string
  licenseDetail?: LicensePlanSource
  licensePlanName?: string
}

/** A configured licence whose plan is not Free. */
export function hasPaidChatboxAIPlan(settings: ChatboxAIPlanSettings): boolean {
  return Boolean(settings.licenseKey?.trim()) && !isChatboxAIPlanFree(settings.licenseDetail, settings.licensePlanName)
}
