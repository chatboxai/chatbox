import { Button, Flex, Loader, Text, TextInput, UnstyledButton } from '@mantine/core'
import { directoryMetricsNotice, directoryRequests, directoryUsers } from '@shared/provider-directory/format'
import type { DirectorySite } from '@shared/provider-directory/schema'
import { IconChevronRight, IconSearch } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ScalableIcon } from '@/components/common/ScalableIcon'
import {
  SettingsListItem,
  SettingsPage,
  SettingsSection,
  useSettingsDensity,
} from '@/components/settings/SettingsLayout'
import { providerDirectoryQuery } from '@/packages/provider-directory/queries'
import { ApiStylePill, DirectoryCountText, DirectoryLogo, DirectoryNoticeText } from './DirectoryParts'

function SiteRow({ site, onOpen }: { site: DirectorySite; onOpen: () => void }) {
  const { t } = useTranslation()
  const touch = useSettingsDensity() === 'touch'
  const notice = directoryMetricsNotice(site.metrics)
  const users = directoryUsers(site.metrics)
  const requests = directoryRequests(site.metrics)

  const stats = touch ? (
    <Flex gap={6} align="center" wrap="wrap">
      <Text span fz={12} c="chatbox-tertiary">
        {t('Users (7 days)')}
      </Text>
      <DirectoryCountText count={users} notice={notice} size={12} />
      {!notice && (
        <>
          <Text span fz={12} c="chatbox-tertiary">
            · {t('Requests (7 days)')}
          </Text>
          <DirectoryCountText count={requests} size={12} />
        </>
      )}
    </Flex>
  ) : (
    <Flex gap="lg" align="center" className="shrink-0">
      {notice ? (
        <DirectoryNoticeText notice={notice} size={13} />
      ) : (
        <>
          <Flex direction="column" align="flex-end" w={88}>
            <DirectoryCountText count={users} />
            <Text fz={11} c="chatbox-tertiary">
              {t('Users (7 days)')}
            </Text>
          </Flex>
          <Flex direction="column" align="flex-end" w={88}>
            <DirectoryCountText count={requests} />
            <Text fz={11} c="chatbox-tertiary">
              {t('Requests (7 days)')}
            </Text>
          </Flex>
        </>
      )}
    </Flex>
  )

  return (
    <SettingsListItem>
      <UnstyledButton
        onClick={onOpen}
        className="w-full rounded-lg"
        aria-label={site.name}
        data-provider-directory-site={site.id}
      >
        <Flex align="center" gap="sm">
          <DirectoryLogo id={site.id} name={site.name} url={site.logo_url} size={36} />
          <Flex direction="column" gap={2} flex={1} miw={0}>
            <Flex align="center" gap={6} miw={0}>
              <Text fz={14} fw={600} truncate>
                {site.name}
              </Text>
              <ApiStylePill style={site.primary_api_style} primary />
            </Flex>
            {site.description && (
              <Text fz={12} c="chatbox-tertiary" lineClamp={1}>
                {site.description}
              </Text>
            )}
            {touch && stats}
          </Flex>
          {!touch && stats}
          <ScalableIcon icon={IconChevronRight} size={18} className="text-chatbox-tint-tertiary shrink-0" />
        </Flex>
      </UnstyledButton>
    </SettingsListItem>
  )
}

export function ProviderDirectoryList() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const query = useQuery(providerDirectoryQuery())
  const [search, setSearch] = useState('')
  const sites = useMemo(() => {
    const keyword = search.trim().toLowerCase()
    const all = query.data?.sites ?? []
    return keyword
      ? all.filter((site) => `${site.name} ${site.description ?? ''}`.toLowerCase().includes(keyword))
      : all
  }, [query.data, search])

  return (
    <SettingsPage
      titleOnTouch
      title={t('Provider Directory')}
      description={t(
        'API providers that submitted their configuration to Chatbox. Import one and enter only your own API key.'
      )}
    >
      <TextInput
        leftSection={<ScalableIcon icon={IconSearch} size={16} />}
        placeholder={t('Search providers') ?? undefined}
        value={search}
        onChange={(event) => setSearch(event.currentTarget.value)}
      />
      {query.isPending ? (
        <Flex justify="center" py="xl" gap="xs" align="center">
          <Loader size="sm" />
          <Text fz={13} c="chatbox-tertiary">
            {t('Loading provider directory...')}
          </Text>
        </Flex>
      ) : query.isError ? (
        <Flex direction="column" align="center" gap="sm" py="xl">
          <Text fz={13} c="chatbox-error">
            {t('Failed to load the provider directory.')}
          </Text>
          <Button variant="light" size="xs" onClick={() => void query.refetch()}>
            {t('Retry')}
          </Button>
        </Flex>
      ) : sites.length === 0 ? (
        <Text fz={13} c="chatbox-tertiary" ta="center" py="xl">
          {search.trim() ? t('No matching providers') : t('No providers in the directory yet')}
        </Text>
      ) : (
        <SettingsSection>
          {sites.map((site) => (
            <SiteRow
              key={site.id}
              site={site}
              onOpen={() => navigate({ to: '/settings/provider/directory/$siteId', params: { siteId: site.id } })}
            />
          ))}
        </SettingsSection>
      )}
      <Text fz={12} c="chatbox-tertiary" lh="18px">
        {t(
          'Usage data covers the last 7 days and comes only from users who enabled data reporting. Providers listed here are third-party services not operated by Chatbox.'
        )}
      </Text>
    </SettingsPage>
  )
}
