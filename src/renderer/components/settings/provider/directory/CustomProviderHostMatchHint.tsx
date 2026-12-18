import { ActionIcon, Button, Flex, Text } from '@mantine/core'
import { isCustomProviderBlankForDirectoryFill } from '@shared/provider-directory/fill'
import {
  buildDirectoryApplyToCustomProviderUpdate,
  buildDirectoryImportUpdate,
  directoryImportKeepsKeyFor,
} from '@shared/provider-directory/import'
import { extractMatchableDirectoryHost } from '@shared/provider-directory/match'
import type { ModelProviderType, ProviderModelInfo, ProviderSettings } from '@shared/types'
import { IconX } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { v4 as uuidv4 } from 'uuid'
import { ScalableIcon } from '@/components/common/ScalableIcon'
import { useStoreReview } from '@/hooks/useStoreReview'
import { providerDirectoryMatchQuery } from '@/packages/provider-directory/queries'
import { settingsStore } from '@/stores/settingsStore'
import { add as addToast } from '@/stores/toastActions'
import { DirectoryLogo } from './DirectoryParts'

interface CustomProviderHostMatchHintProps {
  providerId: string
  providerType: ModelProviderType
  apiHost: string | undefined
  apiPath?: string
  models?: ProviderModelInfo[]
  endpoints?: ProviderSettings['endpoints']
  directoryListingId: string | undefined
}

const MATCH_DEBOUNCE_MS = 400

export function CustomProviderHostMatchHint({
  providerId,
  providerType,
  apiHost,
  apiPath,
  models,
  endpoints,
  directoryListingId,
}: CustomProviderHostMatchHintProps) {
  const { t } = useTranslation()
  const hideForStoreReview = useStoreReview()
  const navigate = useNavigate()
  const [debouncedHost, setDebouncedHost] = useState(apiHost)
  const [dismissedSiteIds, setDismissedSiteIds] = useState<string[]>([])
  const [importing, setImporting] = useState(false)

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedHost(apiHost), MATCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [apiHost])

  const normalizedHost = hideForStoreReview ? null : extractMatchableDirectoryHost(debouncedHost)

  const matchQuery = useQuery({
    ...providerDirectoryMatchQuery(normalizedHost ?? ''),
    enabled: !hideForStoreReview && Boolean(normalizedHost),
  })

  const site = matchQuery.data
  if (hideForStoreReview || !site) return null
  if (apiHost !== debouncedHost) return null
  if (directoryListingId === site.id || dismissedSiteIds.includes(site.id)) return null

  const blank = isCustomProviderBlankForDirectoryFill({ apiHost, apiPath, models, endpoints, site })
  const keepsKey = directoryImportKeepsKeyFor(site, { apiHost, apiPath, type: providerType })

  const handleApply = () => {
    if (importing || apiHost !== debouncedHost) return
    setImporting(true)
    try {
      const currentSettings = settingsStore.getState()
      if (blank) {
        const update = buildDirectoryApplyToCustomProviderUpdate({
          site,
          providerId,
          settings: currentSettings,
        })
        currentSettings.setSettings(update)
        addToast(
          keepsKey
            ? t('Provider imported successfully')
            : t('Provider imported. Enter the API key for the new addresses.')
        )
        return
      }
      const result = buildDirectoryImportUpdate({
        site,
        settings: { providers: currentSettings.providers, customProviders: currentSettings.customProviders },
        newProviderId: `custom-provider-${uuidv4()}`,
        mode: 'new',
        apiKeyFromProviderId: providerId,
      })
      currentSettings.setSettings(result.update)
      addToast(
        keepsKey
          ? t('Provider imported successfully')
          : t('Provider imported. Enter the API key for the new addresses.')
      )
      navigate({ to: '/settings/provider/$providerId', params: { providerId: result.providerId } })
    } catch (error) {
      addToast(error instanceof Error ? error.message : t('Failed to import provider'))
    } finally {
      setImporting(false)
    }
  }

  return (
    <Flex
      align="center"
      gap="sm"
      mt={4}
      className="rounded-lg border border-solid border-chatbox-border-primary bg-chatbox-background-secondary px-3 py-2.5"
    >
      <DirectoryLogo id={site.id} name={site.name} url={site.logo_url} size={28} />
      <Flex direction="column" gap={2} flex={1} miw={0}>
        <Text fz={13} fw={600} truncate>
          {t('Matched {{name}} in provider directory', { name: site.name })}
        </Text>
        <Text fz={12} c="chatbox-tertiary">
          {blank
            ? keepsKey
              ? t('Auto-fill its endpoints and models in one click. Your API key will be kept.')
              : t(
                  'Auto-fill its endpoints and models in one click. Its requests go to other hosts, so enter the API key again.'
                )
            : keepsKey
              ? t('Create a separate provider from the directory. Your current configuration stays unchanged.')
              : t(
                  'Create a separate provider from the directory. Its requests go to another host, so enter the API key after importing.'
                )}
        </Text>
      </Flex>
      <Flex align="center" gap={6} className="shrink-0">
        <Button variant="light" size="compact-sm" loading={importing} disabled={importing} onClick={handleApply}>
          {blank ? t('Auto-fill & import') : t('Import as new provider')}
        </Button>
        <ActionIcon
          variant="subtle"
          color="chatbox-gray"
          size="sm"
          aria-label={t('Dismiss') ?? undefined}
          onClick={() => setDismissedSiteIds((prev) => (prev.includes(site.id) ? prev : [...prev, site.id]))}
        >
          <ScalableIcon icon={IconX} size={14} />
        </ActionIcon>
      </Flex>
    </Flex>
  )
}
