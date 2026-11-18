import { type DeepSeekImportResult, inspectDeepSeekArchive, isDeepSeekShareUrl } from '@chatbox/core/importers/deepseek'
import { isAbortError } from '@chatbox/core/utils/abort'
import { getDeepSeekImportIssueMessage } from '@chatbox/i18n/backup-import-issues'
import { Alert, Button, Checkbox, FileButton, Group, Loader, Select, Stack, Text, TextInput } from '@mantine/core'
import { formatFileSize } from '@shared/utils'
import {
  IconAlertTriangle,
  IconArchive,
  IconArrowRight,
  IconCheck,
  IconCircleCheck,
  IconCircleX,
  IconFileZip,
  IconFolder,
  IconInfoCircle,
  IconLink,
  IconShieldCheck,
} from '@tabler/icons-react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { trackDeepSeekImportClick } from '@/analytics/deepseek-import'
import { rendererApplication } from '@/app/renderer-application'
import { rendererBackupService } from '@/app/renderer-backup'
import platform from '@/platform'
import deepSeekLogo from '@/static/icons/providers/deepseek.png'
import { switchCurrentSession } from '@/stores/session/crud'
import { BackupDialog } from './BackupDialog'
import classes from './DeepSeekImport.module.css'
import { SettingRow, SettingsSection } from './SettingsLayout'

export function DeepSeekImportControls() {
  const { t } = useTranslation()
  const [opened, setOpened] = useState(false)
  const [url, setUrl] = useState('')
  const [preview, setPreview] = useState<{ file: File; count: number }>()
  const [reading, setReading] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState<string>()
  const [result, setResult] = useState<DeepSeekImportResult>()
  const { folders } = rendererApplication.sessionHooks.useSessionFolders()
  const [useFolder, setUseFolder] = useState(false)
  const [folderChoice, setFolderChoice] = useState('deepseek-default')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [archived, setArchived] = useState<Set<string>>(new Set())
  const [archiving, setArchiving] = useState(false)
  const [reviewPage, setReviewPage] = useState(0)
  const inspection = useRef<AbortController | null>(null)
  const task = useSyncExternalStore(
    rendererBackupService.subscribe,
    rendererBackupService.getSnapshot,
    rendererBackupService.getSnapshot
  )
  useEffect(() => () => inspection.current?.abort(), [])
  const close = () => {
    if (archiving) return
    inspection.current?.abort()
    setOpened(false)
    setDragging(false)
    setUrl('')
    setPreview(undefined)
    setError(undefined)
    setResult(undefined)
    setSelected(new Set())
    setArchived(new Set())
    setReviewPage(0)
    setUseFolder(false)
    setFolderChoice('deepseek-default')
  }
  const select = async (file: File | null) => {
    if (!file) return
    inspection.current?.abort()
    const controller = new AbortController()
    inspection.current = controller
    setReading(true)
    setError(undefined)
    setPreview(undefined)
    try {
      const count = await inspectDeepSeekArchive(file, controller.signal)
      if (!controller.signal.aborted) setPreview({ file, count })
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : String(t('Import failed')))
    } finally {
      if (inspection.current === controller) setReading(false)
    }
  }
  const start = async (input: File | string) => {
    if (typeof input === 'string' && isDeepSeekShareUrl(input)) {
      setError(
        String(
          t(
            'This is a link to a shared conversation. Export all your data from DeepSeek and paste the ZIP download link instead.'
          )
        )
      )
      return
    }
    setOpened(false)
    setError(undefined)
    setResult(undefined)
    setUrl('')
    try {
      setResult(
        await rendererBackupService.importDeepSeek(
          input,
          t('Reply did not complete.'),
          useFolder
            ? folderChoice === 'deepseek-default'
              ? { name: t('DeepSeek imports') }
              : { id: folderChoice }
            : undefined
        )
      )
    } catch (failure) {
      if (!isAbortError(failure))
        setError(
          String(
            typeof input === 'string'
              ? t('Could not download the archive. Check the link or select a ZIP file.')
              : failure instanceof Error
                ? failure.message
                : t('Import failed')
          )
        )
    } finally {
      setOpened(true)
    }
  }
  const conversations = result?.importedConversations ?? []
  const remaining = conversations.filter((item) => !archived.has(item.id))
  const firstSessionId = conversations.length ? remaining[0]?.id : result?.firstSessionId
  const archiveSelected = async () => {
    if (archiving || selected.size === 0) return
    setArchiving(true)
    setError(undefined)
    const ids = [...selected]
    try {
      await rendererApplication.sessions.archiveSessions(ids)
      setArchived((current) => new Set([...current, ...ids]))
      setSelected(new Set())
    } catch {
      setError(String(t('Failed to archive conversations. Please try again.')))
    } finally {
      setArchiving(false)
    }
  }
  const resultTitle = result?.cancelled
    ? t('Import stopped. Completed conversations have been kept.')
    : result?.error || (result?.importedSessions === 0 && result.skippedSessions > 0)
      ? result.importedSessions > 0
        ? t('Import incomplete')
        : t('Import failed')
      : t('Import completed')
  const resultTone =
    result?.error || (result?.importedSessions === 0 && result.skippedSessions > 0)
      ? result.importedSessions > 0
        ? 'warning'
        : 'error'
      : result?.cancelled
        ? 'warning'
        : 'success'
  const openImported = () => {
    if (firstSessionId) {
      close()
      switchCurrentSession(firstSessionId)
    }
  }
  return (
    <>
      <SettingsSection title={t('Import conversations')}>
        <SettingRow
          label={t('DeepSeek')}
          description={t('Import a DeepSeek ZIP file or paste its download link.')}
          control={
            <Button
              variant="default"
              size="xs"
              disabled={Boolean(task)}
              onClick={() => {
                setOpened(true)
                trackDeepSeekImportClick({ content: 'deepseek_import' })
              }}
            >
              {t('Import from DeepSeek')}
            </Button>
          }
        />
      </SettingsSection>
      <BackupDialog
        opened={opened}
        onClose={close}
        compact
        title={t('Import from DeepSeek')}
        footer={
          <div className={classes.footerActions}>
            <Button variant="default" disabled={archiving} onClick={close}>
              {result ? t('Done') : t('Cancel')}
            </Button>
            {result && firstSessionId ? (
              <Button
                disabled={archiving}
                onClick={openImported}
                rightSection={<IconArrowRight size={16} aria-hidden />}
              >
                {t('Open imported conversation')}
              </Button>
            ) : null}
          </div>
        }
      >
        <div className={classes.layout}>
          {error || result?.error ? (
            <Alert color="chatbox-error" radius="md">
              {error || result?.error}
            </Alert>
          ) : null}
          {result ? (
            <>
              <div className={classes.resultHeading}>
                <div className={classes.resultIcon} data-tone={resultTone} aria-hidden>
                  {resultTone === 'success' ? (
                    <IconCircleCheck size={26} stroke={1.7} />
                  ) : resultTone === 'warning' ? (
                    <IconAlertTriangle size={25} stroke={1.7} />
                  ) : (
                    <IconCircleX size={26} stroke={1.7} />
                  )}
                </div>
                <Text component="h2" m={0} size="lg" fw={600}>
                  {resultTitle}
                </Text>
              </div>
              {result.refreshPending ? (
                <Alert color="chatbox-warning">{t('Restart Chatbox to refresh the imported data.')}</Alert>
              ) : null}
              <div role="group" aria-label={String(t('Import summary'))} className={classes.stats}>
                <div className={classes.stat}>
                  <strong>{result.importedSessions.toLocaleString()}</strong>
                  <span>{t('Conversations')}</span>
                </div>
                <div className={classes.stat}>
                  <strong>{result.importedMessages.toLocaleString()}</strong>
                  <span>{t('Messages')}</span>
                </div>
                <div className={classes.stat}>
                  <strong>{result.skippedSessions.toLocaleString()}</strong>
                  <span>{t('Skipped')}</span>
                </div>
              </div>
              {conversations.length > 0 ? (
                <details className={classes.review} open>
                  <summary>
                    {t('Review imported conversations')}{' '}
                    <Text span c="dimmed" size="xs">
                      ({conversations.length.toLocaleString()})
                    </Text>
                  </summary>
                  <div className={classes.reviewBody}>
                    <div className={classes.reviewToolbar}>
                      <Checkbox
                        styles={{
                          label: {
                            color:
                              archiving || remaining.length === 0
                                ? 'var(--chatbox-tint-tertiary)'
                                : 'var(--chatbox-tint-primary)',
                            fontSize: 13,
                          },
                        }}
                        label={t('Select all')}
                        disabled={archiving || remaining.length === 0}
                        checked={remaining.length > 0 && selected.size === remaining.length}
                        indeterminate={selected.size > 0 && selected.size < remaining.length}
                        onChange={(event) =>
                          setSelected(new Set(event.currentTarget.checked ? remaining.map((item) => item.id) : []))
                        }
                      />
                      <Button
                        variant="subtle"
                        size="xs"
                        loading={archiving}
                        disabled={selected.size === 0}
                        leftSection={<IconArchive size={15} aria-hidden />}
                        onClick={() => void archiveSelected()}
                      >
                        {t('Archive selected ({{count}})', { count: selected.size })}
                      </Button>
                    </div>
                    <div className={classes.reviewList}>
                      {conversations.slice(reviewPage * 50, (reviewPage + 1) * 50).map((item) => (
                        <div key={item.id} className={classes.reviewRow} data-archived={archived.has(item.id)}>
                          <Checkbox
                            aria-label={String(t('Select {{name}}', { name: item.name }))}
                            disabled={archiving || archived.has(item.id)}
                            checked={selected.has(item.id)}
                            onChange={(event) => {
                              const checked = event.currentTarget.checked
                              setSelected((current) => {
                                const next = new Set(current)
                                if (checked) next.add(item.id)
                                else next.delete(item.id)
                                return next
                              })
                            }}
                          />
                          <Text size="sm" className="min-w-0 flex-1" style={{ overflowWrap: 'anywhere' }}>
                            {item.name}
                          </Text>
                          {archived.has(item.id) ? (
                            <Group gap={4} wrap="nowrap" c="dimmed">
                              <IconCheck size={13} aria-hidden />
                              <Text size="xs">{t('Archived')}</Text>
                            </Group>
                          ) : null}
                        </div>
                      ))}
                    </div>
                    {conversations.length > 50 ? (
                      <Group justify="space-between" mt="sm">
                        <Button
                          variant="default"
                          size="xs"
                          disabled={reviewPage === 0}
                          onClick={() => setReviewPage((page) => page - 1)}
                        >
                          {t('Previous')}
                        </Button>
                        <Text size="xs" c="dimmed">
                          {reviewPage + 1} / {Math.ceil(conversations.length / 50)}
                        </Text>
                        <Button
                          variant="default"
                          size="xs"
                          disabled={(reviewPage + 1) * 50 >= conversations.length}
                          onClick={() => setReviewPage((page) => page + 1)}
                        >
                          {t('Next page')}
                        </Button>
                      </Group>
                    ) : null}
                  </div>
                </details>
              ) : null}
              {result.issueCount > 0 ? (
                <details className={classes.tips}>
                  <summary>
                    {t('Show import details')} ({result.issueCount})
                  </summary>
                  <Stack gap="xs" mt="xs">
                    {result.issues.map((issue, index) => (
                      <Text size="xs" style={{ overflowWrap: 'anywhere' }} key={`${index}-${issue.code}`}>
                        {issue.session ? `${issue.session}: ` : ''}
                        {getDeepSeekImportIssueMessage(issue, t)}
                        {issue.code === 'missing-attachment' && issue.detail ? ` — ${issue.detail}` : ''}
                      </Text>
                    ))}
                  </Stack>
                </details>
              ) : null}
              {result.cleanupPending ? (
                <Text size="xs" c="dimmed">
                  {t('Some temporary files could not be removed. Chatbox will try again on the next start.')}
                </Text>
              ) : null}
            </>
          ) : (
            <>
              <div className={classes.intro}>
                <div className={classes.transfer} aria-hidden>
                  <span className={classes.brand}>
                    <img src={deepSeekLogo} alt="" />
                    DeepSeek
                  </span>
                  <IconArrowRight size={18} stroke={1.5} />
                  <span className={classes.brand}>Chatbox</span>
                </div>
                <div className={classes.assurance}>
                  <IconShieldCheck size={16} stroke={1.7} aria-hidden />
                  <span>{t('Importing does not change your existing conversations.')}</span>
                </div>
              </div>
              <section
                aria-label={String(t('ZIP file'))}
                className={classes.fileCard}
                data-ready={Boolean(preview)}
                data-dragging={dragging}
                onDragOver={(event) => {
                  event.preventDefault()
                  if (!reading) setDragging(true)
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(event) => {
                  event.preventDefault()
                  setDragging(false)
                  if (!reading) void select(event.dataTransfer.files[0] ?? null)
                }}
              >
                <div className={classes.fileHeading}>
                  <div className={classes.fileIcon} aria-hidden>
                    {reading ? <Loader size="sm" /> : <IconFileZip size={25} stroke={1.5} />}
                  </div>
                  <div className={classes.fileText}>
                    <div className={classes.fileName}>{preview ? preview.file.name : t('ZIP file')}</div>
                    <div className={classes.fileMeta}>
                      {reading ? (
                        t('Preparing import...')
                      ) : preview ? (
                        <>
                          {formatFileSize(preview.file.size)} ·{' '}
                          {t('Found {{count}} conversations.', { count: preview.count })}
                        </>
                      ) : platform.type === 'mobile' ? (
                        t('Select the original export ZIP without extracting or repackaging it.')
                      ) : (
                        t('Drop a ZIP file here, or choose a file.')
                      )}
                    </div>
                  </div>
                </div>
                <div className={classes.fileActions}>
                  <FileButton
                    accept=".zip,application/zip,application/octet-stream"
                    onChange={(file) => void select(file)}
                  >
                    {(props) => (
                      <Button
                        {...props}
                        variant={preview ? 'default' : 'filled'}
                        disabled={reading}
                        size="sm"
                        onClick={() => {
                          trackDeepSeekImportClick({ content: 'deepseek_import_zip' })
                          props.onClick()
                        }}
                      >
                        {t('Select ZIP file')}
                      </Button>
                    )}
                  </FileButton>
                  {preview ? (
                    <Button
                      size="sm"
                      onClick={() => void start(preview.file)}
                      rightSection={<IconArrowRight size={15} aria-hidden />}
                    >
                      {t('Start import')}
                    </Button>
                  ) : null}
                </div>
              </section>
              <div className={classes.separator} aria-hidden>
                {t('or')}
              </div>
              <div className={classes.linkRow}>
                <TextInput
                  className={classes.linkField}
                  label={t('Download link')}
                  type="url"
                  autoComplete="off"
                  value={url}
                  placeholder="https://…"
                  leftSection={<IconLink size={16} aria-hidden />}
                  onChange={(event) => setUrl(event.currentTarget.value)}
                  disabled={reading}
                />
                <Button
                  variant={url.trim() ? 'filled' : 'default'}
                  disabled={!url.trim() || reading}
                  onClick={() => void start(url.trim())}
                >
                  {t('Download and import')}
                </Button>
              </div>
              <div className={classes.destination}>
                <div className={classes.sectionTitle}>
                  <IconFolder size={16} aria-hidden />
                  {t('Import location')}
                </div>
                <Checkbox
                  styles={{ label: { color: 'var(--chatbox-tint-primary)', fontSize: 13 } }}
                  label={t('Import into a folder')}
                  checked={useFolder}
                  onChange={(event) => setUseFolder(event.currentTarget.checked)}
                />
                {useFolder ? (
                  <Select
                    label={t('Import folder')}
                    allowDeselect={false}
                    value={folderChoice}
                    data={[
                      { value: 'deepseek-default', label: t('DeepSeek imports') },
                      ...(folders ?? [])
                        .filter(
                          (folder) =>
                            folder.name !== t('DeepSeek imports') || folder.workingDirectory || folder.copilotId
                        )
                        .map((folder) => ({ value: folder.id, label: folder.name })),
                    ]}
                    onChange={(value) => setFolderChoice(value ?? 'deepseek-default')}
                  />
                ) : null}
              </div>
              <div className={classes.tips}>
                <div className={classes.sectionTitle}>
                  <IconInfoCircle size={16} aria-hidden />
                  {t('Before you import')}
                </div>
                <div className={classes.tipsBody}>
                  <p>
                    {t(
                      'Update the DeepSeek app to the latest version before exporting, or export from the official DeepSeek website.'
                    )}
                  </p>
                  <p>
                    {t(
                      'Imported conversations will be added to your list. Your existing conversations will remain unchanged.'
                    )}
                  </p>
                  <p>{t('Select the original export ZIP without extracting or repackaging it.')}</p>
                  <p>
                    {t('Supports up to 4 GB after extraction. For larger exports, please look out for future updates.')}
                  </p>
                </div>
                {platform.type === 'mobile' ? (
                  <p className={classes.mobileHint}>
                    {t(
                      'Keep Chatbox in the foreground and your screen on during import. Large imports may fail if the app goes into the background or the screen turns off.'
                    )}
                  </p>
                ) : null}
              </div>
            </>
          )}
        </div>
      </BackupDialog>
    </>
  )
}
