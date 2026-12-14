import { selectIsSignedIn } from '@chatbox/react/stores'
import { useMemo } from 'react'
import { useProviders } from '@/hooks/useProviders'
import useVersion from '@/hooks/useVersion'
import { useAuthInfoStore } from '@/stores/authInfoStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { getHomeWelcomeCardMode, type HomeWelcomeCardMode } from '@/utils/homeWelcomeCard'

/** Which welcome card the home, session and image creator pages show for the current account and providers. */
export function useHomeWelcomeCardMode(): HomeWelcomeCardMode {
  const { providers } = useProviders()
  const hasLicense = useSettingsStore((s) => Boolean(s.licenseKey))
  const hasExpiredLicense = useSettingsStore((s) => s.hasExpiredLicense)
  const isLoggedIn = useAuthInfoStore(selectIsSignedIn)
  const { isExceeded, isExceededResolved } = useVersion()
  return useMemo(
    () =>
      getHomeWelcomeCardMode({
        providerCount: providers.length,
        isLoggedIn,
        hasLicense,
        hasExpiredLicense,
        hideForStoreReview: isExceeded || !isExceededResolved,
      }),
    [providers.length, isLoggedIn, hasLicense, hasExpiredLicense, isExceeded, isExceededResolved]
  )
}
