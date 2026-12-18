import { createFileRoute } from '@tanstack/react-router'
import { ProviderDirectoryList } from '@/components/settings/provider/directory/ProviderDirectoryList'

export const Route = createFileRoute('/settings/provider/directory/')({ component: RouteComponent })

export function RouteComponent() {
  return <ProviderDirectoryList />
}
