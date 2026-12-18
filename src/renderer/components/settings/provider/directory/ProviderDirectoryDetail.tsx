import NiceModal from '@ebay/nice-modal-react'
import { Anchor, Button, Flex, Loader, Table, Text, UnstyledButton } from '@mantine/core'
import { useElementSize } from '@mantine/hooks'
import {
  type DirectoryModelMetricRow,
  directoryMetricsNotice,
  directoryModelMetricRows,
  directoryReportContentId,
  directoryRequests,
  directorySecondaryApiStyles,
  directoryUsers,
  formatDirectoryModelMetrics,
} from '@shared/provider-directory/format'
import {
  buildDirectoryImportUpdate,
  directoryImportKeepsKeyFor,
  findDirectoryProvider,
} from '@shared/provider-directory/import'
import { IconArrowLeft, IconExternalLink, IconFlag } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { v4 as uuidv4 } from 'uuid'
import { PopoverConfirm } from '@/components/common/PopoverConfirm'
import { ScalableIcon } from '@/components/common/ScalableIcon'
import {
  SettingsListItem,
  SettingsPage,
  SettingsSection,
  useSettingsDensity,
} from '@/components/settings/SettingsLayout'
import { providerDirectorySiteQuery } from '@/packages/provider-directory/queries'
import platform from '@/platform'
import { useSettingsStore } from '@/stores/settingsStore'
import { add as addToast } from '@/stores/toastActions'
import { ApiStylePill, DirectoryCountText, DirectoryLogo, DirectoryNoticeText } from './DirectoryParts'

function Insufficient() {
  const { t } = useTranslation()
  return (
    <Text span fz={12} c="chatbox-tertiary">
      {t('Insufficient data')}
    </Text>
  )
}

function useMetricCells(row: DirectoryModelMetricRow) {
  const { i18n } = useTranslation()
  const values = formatDirectoryModelMetrics(row.metrics, i18n.language)
  const cell = (text: string | null) =>
    text === null ? (
      <Insufficient />
    ) : (
      <Text span fz={13} className="tabular-nums whitespace-nowrap">
        {text}
      </Text>
    )
  return {
    success: cell(values.successRate),
    error: cell(values.errorRate),
    ttft: cell(values.ttft),
    speed: cell(values.speed),
  }
}

function MetricTableRow({ row }: { row: DirectoryModelMetricRow }) {
  const cells = useMetricCells(row)
  return (
    <Table.Tr>
      <Table.Td>
        <Text fz={13} fw={500} className="break-all">
          {row.nickname || row.modelId}
        </Text>
      </Table.Td>
      <Table.Td ta="right">{cells.ttft}</Table.Td>
      <Table.Td ta="right">{cells.success}</Table.Td>
      <Table.Td ta="right">{cells.error}</Table.Td>
      <Table.Td ta="right">{cells.speed}</Table.Td>
    </Table.Tr>
  )
}

function MetricCard({ row }: { row: DirectoryModelMetricRow }) {
  const { t } = useTranslation()
  const cells = useMetricCells(row)
  const item = (label: string, cell: ReactNode) => (
    <Flex justify="space-between" gap="sm">
      <Text fz={12} c="chatbox-tertiary">
        {label}
      </Text>
      {cell}
    </Flex>
  )
  return (
    <SettingsListItem>
      <Flex direction="column" gap={4} w="100%">
        <Text fz={14} fw={600} className="break-all">
          {row.nickname || row.modelId}
        </Text>
        {item(t('Time to first token P50 / P90'), cells.ttft)}
        {item(t('Success rate'), cells.success)}
        {item(t('Error rate'), cells.error)}
        {item(t('Generation speed'), cells.speed)}
      </Flex>
    </SettingsListItem>
  )
}

function LinkButton({ url, children }: { url?: string; children: ReactNode }) {
  if (!url) return null
  return (
    <Button
      variant="light"
      color="chatbox-gray"
      size="xs"
      rightSection={<ScalableIcon icon={IconExternalLink} size={14} />}
      onClick={() => void platform.openLink(url)}
    >
      {children}
    </Button>
  )
}

export function ProviderDirectoryDetail({ siteId }: { siteId: string }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const touch = useSettingsDensity() === 'touch'
  const { ref: metricsRef, width: metricsWidth } = useElementSize()
  const detail = useQuery(providerDirectorySiteQuery(siteId))
  const setSettings = useSettingsStore((s) => s.setSettings)
  const providers = useSettingsStore((s) => s.providers)
  const customProviders = useSettingsStore((s) => s.customProviders)

  const site = detail.data
  const existing = findDirectoryProvider(customProviders, siteId)
  const existingSettings = existing ? providers?.[existing.id] : undefined
  const keepsKey =
    site &&
    directoryImportKeepsKeyFor(site, {
      apiHost: existingSettings?.apiHost,
      apiPath: existingSettings?.apiPath,
      type: existing?.type,
    })

  const back = (
    <Anchor
      component="button"
      type="button"
      fz={13}
      c="chatbox-secondary"
      className="inline-flex items-center gap-1 self-start"
      onClick={() => navigate({ to: '/settings/provider/directory' })}
    >
      <ScalableIcon icon={IconArrowLeft} size={14} />
      {t('Provider Directory')}
    </Anchor>
  )

  if (!site) {
    return (
      <SettingsPage title={t('Provider Directory')} titleOnTouch>
        {back}
        {detail.isPending ? (
          <Flex justify="center" py="xl">
            <Loader size="sm" />
          </Flex>
        ) : (
          <Flex direction="column" align="center" gap="sm" py="xl">
            <Text fz={13} c="chatbox-error">
              {t('Failed to load the provider directory.')}
            </Text>
            <Button variant="light" size="xs" onClick={() => void detail.refetch()}>
              {t('Retry')}
            </Button>
          </Flex>
        )}
      </SettingsPage>
    )
  }

  const handleImport = () => {
    try {
      const result = buildDirectoryImportUpdate({
        site,
        settings: { providers, customProviders },
        newProviderId: `custom-provider-${uuidv4()}`,
        mode: 'replace',
      })
      setSettings(result.update)
      addToast(
        result.isUpdate
          ? keepsKey
            ? t('Provider updated successfully')
            : t('Provider updated. Enter the API key for the new addresses.')
          : t('Provider imported successfully')
      )
      navigate({ to: '/settings/provider/$providerId', params: { providerId: result.providerId } })
    } catch (error) {
      addToast(error instanceof Error ? error.message : t('Failed to import provider'))
    }
  }

  const importButton = existing ? (
    <Flex gap="xs">
      <Button
        variant="light"
        onClick={() => navigate({ to: '/settings/provider/$providerId', params: { providerId: existing.id } })}
      >
        {t('Open')}
      </Button>
      <PopoverConfirm
        title={
          keepsKey
            ? t("Replace this provider's address and model list with the directory version? Your API key is kept.")
            : t(
                "Replace this provider's address and model list with the directory version? Its requests go to another host, so enter the API key after updating."
              )
        }
        onConfirm={handleImport}
      >
        <Button>{t('Update from directory')}</Button>
      </PopoverConfirm>
    </Flex>
  ) : (
    <Button onClick={handleImport}>{t('Add to my providers')}</Button>
  )

  const notice = directoryMetricsNotice(site.metrics)
  const rows = directoryModelMetricRows(site, site.models)

  return (
    <SettingsPage
      titleOnTouch
      title={
        <Flex align="center" gap="sm" component="span">
          <DirectoryLogo id={site.id} name={site.name} url={site.logo_url} size={32} />
          <span className="min-w-0 break-words">{site.name}</span>
        </Flex>
      }
      description={site.description}
      action={touch ? undefined : importButton}
    >
      {back}
      {touch && <Flex direction="column">{importButton}</Flex>}

      <SettingsSection title={t('Overview')}>
        <SettingsListItem>
          <Flex gap="xl" wrap="wrap">
            <Flex direction="column" gap={2}>
              <Text fz={12} c="chatbox-tertiary">
                {t('Users (7 days)')}
              </Text>
              <DirectoryCountText count={directoryUsers(site.metrics)} notice={notice} size={18} />
            </Flex>
            {!notice && (
              <Flex direction="column" gap={2}>
                <Text fz={12} c="chatbox-tertiary">
                  {t('Requests (7 days)')}
                </Text>
                <DirectoryCountText count={directoryRequests(site.metrics)} size={18} />
              </Flex>
            )}
            <Flex direction="column" gap={4}>
              <Text fz={12} c="chatbox-tertiary">
                {t('API formats')}
              </Text>
              <Flex gap={6} wrap="wrap">
                <ApiStylePill style={site.primary_api_style} primary />
                {directorySecondaryApiStyles(site).map((style) => (
                  <ApiStylePill key={style} style={style} />
                ))}
              </Flex>
            </Flex>
          </Flex>
        </SettingsListItem>
        {(site.website_url || site.docs_url || site.api_key_url) && (
          <SettingsListItem>
            <Flex gap="xs" wrap="wrap">
              <LinkButton url={site.api_key_url}>{t('Get API Key')}</LinkButton>
              <LinkButton url={site.website_url}>{t('Website')}</LinkButton>
              <LinkButton url={site.docs_url}>{t('Docs')}</LinkButton>
            </Flex>
          </SettingsListItem>
        )}
      </SettingsSection>

      <div ref={metricsRef} className="flex flex-col min-w-0">
        <SettingsSection
          title={t('Model performance (last 7 days)')}
          description={t('Collected from Chatbox users who enabled data reporting.')}
        >
          {notice ? (
            <SettingsListItem>
              <DirectoryNoticeText notice={notice} size={13} />
            </SettingsListItem>
          ) : detail.isPending ? (
            <SettingsListItem>
              <Flex justify="center">
                <Loader size="sm" />
              </Flex>
            </SettingsListItem>
          ) : touch || metricsWidth < 640 ? (
            rows.map((row) => <MetricCard key={row.modelId} row={row} />)
          ) : (
            <SettingsListItem>
              <Table.ScrollContainer minWidth={600}>
                <Table verticalSpacing={6} horizontalSpacing="xs" withRowBorders>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th fz={12}>{t('Model')}</Table.Th>
                      <Table.Th fz={12} ta="right">
                        {t('Time to first token P50 / P90')}
                      </Table.Th>
                      <Table.Th fz={12} ta="right">
                        {t('Success rate')}
                      </Table.Th>
                      <Table.Th fz={12} ta="right">
                        {t('Error rate')}
                      </Table.Th>
                      <Table.Th fz={12} ta="right">
                        {t('Generation speed')}
                      </Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {rows.map((row) => (
                      <MetricTableRow key={row.modelId} row={row} />
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            </SettingsListItem>
          )}
        </SettingsSection>
      </div>

      <Flex direction="column" gap="xs">
        <Text fz={12} c="chatbox-tertiary" lh="18px">
          {t(
            'This provider is a third-party service not operated by Chatbox. Chatbox does not guarantee its availability, pricing or data handling. Review its terms before entering your API key.'
          )}
        </Text>
        <UnstyledButton
          className="inline-flex items-center gap-1 self-start text-chatbox-tint-tertiary hover:text-chatbox-tint-error"
          onClick={() => void NiceModal.show('report-content', { contentId: directoryReportContentId(site.id) })}
        >
          <ScalableIcon icon={IconFlag} size={14} />
          <Text span fz={12} c="inherit">
            {t('Report this provider')}
          </Text>
        </UnstyledButton>
      </Flex>
    </SettingsPage>
  )
}
