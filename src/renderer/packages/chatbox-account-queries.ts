import { queryOptions } from '@tanstack/react-query'
import { getLicenseDetailRealtime } from './remote'

/** React Query keys for the signed-in Chatbox account. Signing out removes everything under `all`. */
export const chatboxAccountQueryKeys = {
  all: ['chatbox-account'] as const,
  userProfile: () => [...chatboxAccountQueryKeys.all, 'user-profile'] as const,
  userLicenses: () => [...chatboxAccountQueryKeys.all, 'user-licenses'] as const,
  licenseInspection: (email: string | undefined, licenseKey: string | null | undefined) =>
    [...chatboxAccountQueryKeys.all, 'license-inspection', email, licenseKey] as const,
  licenseDetail: (licenseKey: string | undefined) =>
    [...chatboxAccountQueryKeys.all, 'license-detail', licenseKey] as const,
}

/** Realtime licence detail for `licenseKey`, shared by every view that shows quota or plan state. */
export function licenseDetailQueryOptions(licenseKey: string) {
  return queryOptions({
    queryKey: chatboxAccountQueryKeys.licenseDetail(licenseKey),
    queryFn: () => getLicenseDetailRealtime({ licenseKey }),
    retry: 1,
  })
}
