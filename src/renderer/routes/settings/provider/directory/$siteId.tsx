import { createFileRoute } from '@tanstack/react-router'
import { ProviderDirectoryDetail } from '@/components/settings/provider/directory/ProviderDirectoryDetail'

export const Route = createFileRoute('/settings/provider/directory/$siteId')({ component: RouteComponent })

export function RouteComponent() {
  const { siteId } = Route.useParams()
  return <ProviderDirectoryDetail key={siteId} siteId={siteId} />
}
