import { Button, Text } from '@mantine/core'
import { ON_DEVICE_EMBEDDING_MODEL, ON_DEVICE_EMBEDDING_MODEL_STRING } from '@shared/on-device-embedding'
import { formatFileSize } from '@shared/utils'
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import PopoverConfirm from '@/components/common/PopoverConfirm'
import { AppTooltip as Tooltip } from '@/components/ui/tooltip'
import { ON_DEVICE_EMBEDDING_STATUS_KEY, useOnDeviceEmbeddingStatus } from '@/packages/local-models/on-device-embedding'
import { toastError } from '@/packages/toast'
import platform from '@/platform'
import { LocationPill, ModelRow, SourceGroup, StatusPill } from './LocalModelsParts'

/** The embedding model Chatbox downloads and runs, in the Embedding panel; absent where the platform cannot run it. */
export function OnDeviceEmbeddingSource({ usage }: { usage: Map<string, number> }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { data: status, isFetchedAfterMount } = useOnDeviceEmbeddingStatus()
  const [progress, setProgress] = useState<number>()
  const [error, setError] = useState<string>()
  const [deleting, setDeleting] = useState(false)
  const usedBy = usage.get(ON_DEVICE_EMBEDDING_MODEL_STRING) ?? 0

  const refreshStatus = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ON_DEVICE_EMBEDDING_STATUS_KEY }),
    [queryClient]
  )

  const download = useCallback(
    async (from = 0) => {
      setError(undefined)
      setProgress(from)
      try {
        await platform.onDeviceEmbedding?.download(setProgress)
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
      } finally {
        await refreshStatus()
        setProgress(undefined)
      }
    },
    [refreshStatus]
  )

  // A download keeps running in the main process after this page closes, so reopening it follows its progress.
  // Only a status fetched after opening tells whether it still runs.
  useEffect(() => {
    void refreshStatus()
  }, [refreshStatus])
  const runningDownload = isFetchedAfterMount && progress === undefined ? status?.downloadProgress : undefined
  useEffect(() => {
    if (runningDownload !== undefined) void download(runningDownload)
  }, [runningDownload, download])

  const remove = async () => {
    setDeleting(true)
    try {
      const result = await platform.onDeviceEmbedding?.delete()
      if (result?.usedBy) {
        toastError(
          t('Used by {{count}} knowledge bases. Delete those knowledge bases first.', { count: result.usedBy })
        )
      } else if (result?.error) {
        toastError(result.error)
      }
    } finally {
      await refreshStatus()
      setDeleting(false)
    }
  }

  if (!status) return null

  const unsupported = !status.supported
  const pill = unsupported ? (
    <StatusPill tone="neutral">{t('Not supported')}</StatusPill>
  ) : progress !== undefined ? (
    <StatusPill tone="brand">{t('Downloading')}</StatusPill>
  ) : !status.installed ? (
    <StatusPill tone="brand">{t('Recommended')}</StatusPill>
  ) : usedBy ? (
    <StatusPill tone="success">{t('In use')}</StatusPill>
  ) : (
    <StatusPill tone="success">{t('Available')}</StatusPill>
  )

  const size = formatFileSize(ON_DEVICE_EMBEDDING_MODEL.sizeBytes)
  const meta = unsupported
    ? t("This device doesn't support knowledge bases, so it can't use on-device knowledge search models.")
    : error ||
      (status.installed
        ? [size, usedBy ? t('Used by {{count}} knowledge bases', { count: usedBy }) : t('Not used')].join(' · ')
        : t('Download {{size}} · About 100 languages · {{dimensions}} dimensions', {
            size,
            dimensions: ON_DEVICE_EMBEDDING_MODEL.dimensions,
          }))

  const deleteButton = (
    <Button size="compact-sm" variant="default" color="chatbox-error" loading={deleting} disabled={usedBy > 0}>
      {t('Delete')}
    </Button>
  )
  const action = unsupported ? null : progress !== undefined ? (
    <Text span fz={12} c="chatbox-secondary">
      {t('Downloading… {{percent}}%', { percent: Math.round(progress * 100) })}
    </Text>
  ) : !status.installed ? (
    <Button size="compact-sm" variant="light" onClick={() => void download()}>
      {t('Download')}
    </Button>
  ) : usedBy ? (
    <Tooltip label={t('Used by {{count}} knowledge bases. Delete those knowledge bases first.', { count: usedBy })}>
      <span>{deleteButton}</span>
    </Tooltip>
  ) : (
    <PopoverConfirm
      title={String(t('Delete {{name}}? You can download it again later.', { name: ON_DEVICE_EMBEDDING_MODEL.name }))}
      confirmButtonText={String(t('Delete model'))}
      confirmButtonColor="chatbox-error"
      onConfirm={() => void remove()}
    >
      {deleteButton}
    </PopoverConfirm>
  )

  return (
    <SourceGroup
      name={t('Downloaded by Chatbox')}
      badges={<LocationPill location="local" />}
      meta={t('Downloaded and managed by Chatbox')}
    >
      <ModelRow name={ON_DEVICE_EMBEDDING_MODEL.name} badges={pill} meta={meta} action={action} />
    </SourceGroup>
  )
}
