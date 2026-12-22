import { Box, Flex } from '@mantine/core'
import { SystemProviders } from '@shared/defaults'
import { isFreeDesktopProviderId } from '@shared/models/free-desktop-policy'
import { isProviderAvailableOnPlatform } from '@shared/providers'
import type { ProviderInfo } from '@shared/types'
import { createFileRoute, Outlet, useRouterState } from '@tanstack/react-router'
import { zodValidator } from '@tanstack/zod-adapter'
import { useMemo } from 'react'
import { z } from 'zod'
import { ProviderList } from '@/components/settings/provider/ProviderList'
import { useIsSmallScreen } from '@/hooks/useScreenChange'
import platform from '@/platform'
import { useSettingsStore } from '@/stores/settingsStore'

const searchSchema = z.object({
  import: z.string().optional(),
  custom: z.boolean().optional(),
})

export const Route = createFileRoute('/settings/provider')({
  component: RouteComponent,
  validateSearch: zodValidator(searchSchema),
})

export function RouteComponent() {
  const isSmallScreen = useIsSmallScreen()
  const routerState = useRouterState()
  const providersMap = useSettingsStore((state) => state.providers)
  const providers = useMemo<ProviderInfo[]>(
    () => SystemProviders()
      .filter((p) => isFreeDesktopProviderId(p.id) && isProviderAvailableOnPlatform(p.id, platform.type))
      .map((p) => ({ ...p, ...(providersMap?.[p.id] || {}) })),
    [providersMap]
  )
  const isIndex = routerState.location.pathname.replace(/\/$/, '') === '/settings/provider'
  return (
    <Flex h="100%" w="100%">
      {(!isSmallScreen || isIndex) && <ProviderList providers={providers} />}
      {!(isSmallScreen && isIndex) && (
        <Box flex="1 1 75%" className="overflow-auto">
          <Outlet />
        </Box>
      )}
    </Flex>
  )
}
