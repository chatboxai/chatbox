import { PROVIDER_DIRECTORY_BROWSE_ENABLED } from '@shared/provider-directory/availability'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { ProviderDirectoryList } from '@/components/settings/provider/directory/ProviderDirectoryList'

export const Route = createFileRoute('/settings/provider/directory/')({
  beforeLoad: () => (PROVIDER_DIRECTORY_BROWSE_ENABLED ? undefined : redirect({ to: '/settings/provider' })),
  component: RouteComponent,
})

export function RouteComponent() {
  return <ProviderDirectoryList />
}
