import { Button, Flex, Image, Loader, Progress, Stack, Text } from '@mantine/core'
import {
  IconAlertCircle,
  IconArrowUp,
  IconCheck,
  IconCircleCheck,
  IconCopy,
  IconDownload,
  IconRefresh,
  IconSparkles,
} from '@tabler/icons-react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ICON_STROKE_WIDTH } from '@/components/common/IconButton'
import { ScalableIcon } from '@/components/common/ScalableIcon'
import { useCopied } from '@/hooks/useCopied'
import { getLogger } from '@/lib/utils'
import { buildChatboxUrl } from '@/packages/remote'
import platform from '@/platform'
import iconPNG from '@/static/icon.png'
import { installUpdate, useUpdateStore } from '@/stores/updateStore'

const log = getLogger('update-status')

/** App icon, name and version, with a copy action for bug reports. */
export function AppVersionHeader({ version }: { version: string }) {
  const { t } = useTranslation()
  const { copied, copy } = useCopied(version)
  const hasVersion = /\d/.test(version)

  return (
    <Flex align="center" gap="md">
      <Image src={iconPNG} w={56} h={56} radius="lg" />
      <Stack gap={2} miw={0}>
        <Text component="h2" m={0} fz={18} fw={600} lh="26px">
          Chatbox
        </Text>
        {hasVersion && (
          <Flex align="center" gap="xs">
            <Text fz={13} lh="20px" c="chatbox-secondary">
              {t('Version {{version}}', { version })}
            </Text>
            <Button
              variant="subtle"
              color="chatbox-tertiary"
              size="compact-xs"
              fw={400}
              leftSection={<ScalableIcon icon={copied ? IconCheck : IconCopy} size={12} />}
              onClick={copy}
            >
              {copied ? t('Copied') : t('Copy')}
            </Button>
          </Flex>
        )}
      </Stack>
    </Flex>
  )
}

/**
 * One fixed card for the update state: icon, conclusion, one line of explanation and at most two
 * actions. Desktop checks, downloads and installs in place; mobile and web open the download page.
 */
export function UpdateStatusCard({ language, needCheckUpdate }: { language: string; needCheckUpdate: boolean }) {
  if (platform.type === 'desktop') {
    return <DesktopUpdateStatus language={language} />
  }
  return <ExternalUpdateStatus language={language} needCheckUpdate={needCheckUpdate} />
}

type Tone = 'neutral' | 'brand' | 'error'

function StatusCard({
  icon,
  tone = 'neutral',
  title,
  description,
  actions,
  progress,
}: {
  icon: ReactNode
  tone?: Tone
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  progress?: number
}) {
  const toneClass =
    tone === 'brand'
      ? 'border-chatbox-border-brand bg-chatbox-background-brand-secondary'
      : tone === 'error'
        ? 'border-chatbox-border-error bg-chatbox-background-raised'
        : 'border-chatbox-border-primary bg-chatbox-background-raised'
  return (
    <div data-testid="update-status" className={`relative overflow-hidden rounded-lg border border-solid ${toneClass}`}>
      {/* Actions move under the text when the card is too narrow, such as on small screens or with long translations. */}
      <Flex align="center" columnGap="sm" rowGap="xs" px="md" py="sm" mih={64} wrap="wrap">
        <Flex align="center" gap="sm" className="min-w-0 flex-[1_1_160px]">
          <Flex w={24} justify="center" className="flex-none">
            {icon}
          </Flex>
          <Stack gap={2} className="min-w-0 flex-1">
            <Text fz={14} fw={600} lh="20px" c={tone === 'error' ? 'chatbox-error' : 'chatbox-primary'}>
              {title}
            </Text>
            {description && (
              <Text fz={12} lh="18px" c="chatbox-tertiary">
                {description}
              </Text>
            )}
          </Stack>
        </Flex>
        {actions && (
          <Flex align="center" justify="flex-end" gap="xs" wrap="wrap" className="ml-auto">
            {actions}
          </Flex>
        )}
      </Flex>
      {progress !== undefined && (
        <Progress value={progress} size={3} radius={0} className="absolute inset-x-0 bottom-0" />
      )}
    </div>
  )
}

function formatMegabytes(bytes: number) {
  return `${Math.round(bytes / (1024 * 1024))} MB`
}

const statusIcon = (icon: typeof IconCheck, className: string) => (
  <ScalableIcon icon={icon} size={20} strokeWidth={ICON_STROKE_WIDTH} className={className} />
)

function DesktopUpdateStatus({ language }: { language: string }) {
  const { t } = useTranslation()
  const status = useUpdateStore((s) => s.status)
  const progress = useUpdateStore((s) => s.progress)
  const downloadedBytes = useUpdateStore((s) => s.downloadedBytes)
  const totalBytes = useUpdateStore((s) => s.totalBytes)
  const updateVersion = useUpdateStore((s) => s.version)
  const lastCheckedAt = useUpdateStore((s) => s.lastCheckedAt)
  const versionLabel = updateVersion ? `v${updateVersion}` : ''
  const changelogUrl = `https://chatboxai.app/${language.split('-')[0] || 'en'}/help-center/changelog`

  const handleCheck = async () => {
    useUpdateStore.setState({ status: 'checking', error: null })
    try {
      const result = await platform.checkForUpdate?.()
      // If check was skipped (another check already in progress), reset UI
      if (result && !result.started) {
        const { status: currentStatus } = useUpdateStore.getState()
        if (currentStatus === 'checking') {
          useUpdateStore.setState({ status: 'idle' })
        }
      }
    } catch (error) {
      log.error('Update check failed:', error)
      useUpdateStore.setState({ status: 'error', error: error instanceof Error ? error.message : String(error) })
    }
    // Safety timeout: if still stuck at 'checking' after 30s, reset
    setTimeout(() => {
      if (useUpdateStore.getState().status === 'checking') {
        useUpdateStore.setState({ status: 'idle' })
      }
    }, 30_000)
  }

  const checkButton = (
    <Button size="xs" variant="default" onClick={handleCheck}>
      {t('Check Update')}
    </Button>
  )

  switch (status) {
    case 'checking':
      return (
        <StatusCard
          icon={<Loader size={18} />}
          title={t('Checking...')}
          description={t('This usually takes a few seconds')}
        />
      )
    case 'available':
    case 'downloading':
      return (
        <StatusCard
          icon={statusIcon(IconDownload, 'text-chatbox-tint-brand')}
          title={t('Downloading {{version}}', { version: versionLabel })}
          description={
            totalBytes
              ? `${Math.round(progress)}% · ${formatMegabytes(downloadedBytes ?? 0)} / ${formatMegabytes(totalBytes)}`
              : `${Math.round(progress)}%`
          }
          actions={
            <Button
              size="xs"
              variant="subtle"
              color="chatbox-secondary"
              fw={400}
              onClick={() => platform.openLink(changelogUrl)}
            >
              {t('Changelog')}
            </Button>
          }
          progress={progress}
        />
      )
    case 'downloaded':
      return (
        <StatusCard
          tone="brand"
          icon={statusIcon(IconSparkles, 'text-chatbox-tint-brand')}
          title={t('{{version}} is ready', { version: versionLabel })}
          description={t('Restart Chatbox to finish the update. Unsent text in the input box is kept.')}
          actions={
            <Button size="xs" variant="default" leftSection={<IconRefresh size={14} />} onClick={installUpdate}>
              {t('Restart & Update')}
            </Button>
          }
        />
      )
    case 'error':
      return (
        <StatusCard
          tone="error"
          icon={statusIcon(IconAlertCircle, 'text-chatbox-tint-error')}
          title={t('Update failed')}
          description={t("Couldn't check for or download the update")}
          actions={
            <>
              <Button
                size="xs"
                variant="subtle"
                color="chatbox-secondary"
                fw={400}
                onClick={() => platform.openLink(buildChatboxUrl('/redirect_app/homepage/'))}
              >
                {t('Download from official site')}
              </Button>
              <Button size="xs" variant="outline" color="chatbox-error" onClick={handleCheck}>
                {t('Retry')}
              </Button>
            </>
          }
        />
      )
    case 'up-to-date':
      return (
        <StatusCard
          icon={statusIcon(IconCircleCheck, 'text-chatbox-tint-success')}
          title={t('Already up to date')}
          description={
            lastCheckedAt
              ? t('Last checked: {{time}}', { time: new Date(lastCheckedAt).toLocaleString(language) })
              : undefined
          }
          actions={checkButton}
        />
      )
    default:
      return (
        <StatusCard
          icon={statusIcon(IconRefresh, 'text-chatbox-tint-tertiary')}
          title={t('Updates')}
          description={t('Check whether a new version is available')}
          actions={checkButton}
        />
      )
  }
}

function ExternalUpdateStatus({ language, needCheckUpdate }: { language: string; needCheckUpdate: boolean }) {
  const { t } = useTranslation()
  const openDownloadPage = () => platform.openLink(buildChatboxUrl(`/redirect_app/check_update/${language}`))

  if (needCheckUpdate) {
    return (
      <StatusCard
        icon={statusIcon(IconArrowUp, 'text-chatbox-tint-brand')}
        title={t('New version available')}
        actions={
          <Button size="xs" variant="default" onClick={openDownloadPage}>
            {t('Go to update')}
          </Button>
        }
      />
    )
  }
  return (
    <StatusCard
      icon={statusIcon(IconRefresh, 'text-chatbox-tint-tertiary')}
      title={t('Updates')}
      description={t('Check whether a new version is available')}
      actions={
        <Button size="xs" variant="default" onClick={openDownloadPage}>
          {t('Check Update')}
        </Button>
      }
    />
  )
}
