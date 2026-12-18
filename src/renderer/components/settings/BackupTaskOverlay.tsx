import { Button, Loader, Progress, Stack, Text } from '@mantine/core'
import { useEffect, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { trackDeepSeekImportClick } from '@/analytics/deepseek-import'
import { rendererBackupService } from '@/app/renderer-backup'
import { useBackupNavigationGuard } from '@/hooks/useBackupNavigationGuard'
import platform from '@/platform'
import { BackupDialog } from './BackupDialog'
import classes from './DeepSeekImport.module.css'

export function BackupTaskOverlay() {
  const { t } = useTranslation()
  const state = useSyncExternalStore(
    rendererBackupService.subscribe,
    rendererBackupService.getSnapshot,
    rendererBackupService.getSnapshot
  )
  const confirmLeave = useBackupNavigationGuard(rendererBackupService)
  useEffect(
    () =>
      platform.onTaskCloseRequest?.(() => {
        void confirmLeave().then((confirmed) => platform.finishTaskClose?.(confirmed))
      }),
    [confirmLeave]
  )
  if (!state) return null
  const cancel = () => {
    const current = rendererBackupService.getSnapshot()
    if (current?.operation === 'deepseek' && current.deepSeekSource && !current.cancelling)
      trackDeepSeekImportClick({ content: 'deepseek_import_cancel', type: current.deepSeekSource })
    rendererBackupService.cancel()
  }
  const phases = {
    preparing: t('Preparing backup operation...'),
    records: t('Processing conversations...'),
    resources: t('Processing resources...'),
    validating: t('Validating backup...'),
    publishing: t('Restoring data...'),
    cleaning: t('Cleaning up...'),
    complete: t('Finishing...'),
  }
  const deepSeekPhases = {
    reading: t('Reading archive...'),
    preparing: t('Preparing import...'),
    importing: t('Processing conversations...'),
    cleaning: t('Cleaning up...'),
  }
  return (
    <BackupDialog
      opened
      onClose={() => rendererBackupService.cancel()}
      closeOnClickOutside={false}
      closeOnEscape={false}
      withCloseButton={false}
      status
      compact={state.operation === 'deepseek'}
      title={
        state.operation === 'export'
          ? t('Export Data')
          : state.operation === 'deepseek'
            ? t('Import from DeepSeek')
            : t('Import Backup')
      }
      footer={
        <Button variant="default" disabled={state.cancelling} onClick={cancel}>
          {t('Cancel')}
        </Button>
      }
    >
      <Stack
        gap="md"
        align="center"
        aria-live="polite"
        className={state.operation === 'deepseek' ? classes.progressPanel : undefined}
      >
        {state.operation === 'deepseek' ? (
          <div className={classes.progressMark}>
            <Loader size={30} />
          </div>
        ) : (
          <Loader size="lg" />
        )}
        <Text size={state.operation === 'deepseek' ? 'lg' : 'sm'} fw={state.operation === 'deepseek' ? 600 : undefined}>
          {state.cancelling
            ? t('Cancelling...')
            : state.download
              ? t('Downloading archive...')
              : state.deepSeek
                ? deepSeekPhases[state.deepSeek.phase]
                : phases[state.progress.phase]}
        </Text>
        {state.deepSeek?.phase === 'importing' && state.deepSeek.total > 0 ? (
          <Progress
            className={classes.progressBar}
            size={5}
            radius="xl"
            transitionDuration={0}
            value={Math.min(100, (state.deepSeek.processed / state.deepSeek.total) * 100)}
            aria-label={String(t('Processing conversations...'))}
          />
        ) : null}
        {state.download ? (
          <Text size="sm">
            {(state.download.received / 1024 / 1024).toFixed(1)} MB
            {state.download.total ? ` / ${(state.download.total / 1024 / 1024).toFixed(1)} MB` : ''}
          </Text>
        ) : null}
        {state.deepSeek?.phase === 'reading' ? (
          <Text size="sm" c="dimmed">
            {t('Extracted {{files}} files · {{bytes}} MB', {
              files: state.deepSeek.extractedFiles,
              bytes: (state.deepSeek.extractedBytes / 1024 / 1024).toFixed(1),
            })}
          </Text>
        ) : null}
        {state.deepSeek?.phase === 'importing' ? (
          <Text size="sm">
            {t('Processed {{processed}} / {{total}} conversations. Imported {{imported}}.', {
              processed: state.deepSeek.processed,
              total: state.deepSeek.total,
              imported: state.deepSeek.importedSessions,
            })}
          </Text>
        ) : null}
        {state.operation === 'deepseek' && platform.type === 'mobile' ? (
          <Text size="xs" c="dimmed" maw={360} ta="center">
            {t(
              'Keep Chatbox in the foreground and your screen on during import. Large imports may fail if the app goes into the background or the screen turns off.'
            )}
          </Text>
        ) : null}
        {state.operation !== 'deepseek' ? (
          <Text size="sm" c="dimmed">
            {t('{{messages}} messages · {{resources}} resources · {{bytes}} MB processed', {
              messages: state.progress.messages,
              resources: state.progress.resources,
              bytes: (state.progress.bytes / 1024 / 1024).toFixed(1),
            })}
          </Text>
        ) : null}
      </Stack>
    </BackupDialog>
  )
}
