import type { SingleSessionImportResult } from '@chatbox/core/importers/chat-attachment'
import { Alert, Button, Stack, Text } from '@mantine/core'
import { IconAlertTriangle, IconInfoCircle } from '@tabler/icons-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { setPendingBackupImport } from '@/app/pending-backup-import'
import { rendererBackupService } from '@/app/renderer-backup'
import { AdaptiveModal } from '@/components/common/AdaptiveModal'
import { navigateToSettings } from '@/modals/settings-navigation'
import { switchCurrentSession } from '@/stores/session/crud'
import * as toastActions from '@/stores/toastActions'
import type { ChatExportPromptBatch } from './chatExportAttachment'

export interface ChatExportImportModalProps {
  batch: ChatExportPromptBatch | null
  onClose: () => void
  onClearQueue?: () => void
  onImportComplete?: (firstSessionId: string) => void
  onAttachNormally: (files: File[]) => void
}

interface ModalPresentation {
  title: string
  description: string
  callout: { tone: 'info' | 'warning'; text: string; showSettingsAction: boolean } | null
  primaryLabel: string
  primaryMode: 'settings' | 'import'
  pendingSettingsKind?: 'chatbox-backup' | 'deepseek-archive'
  pendingSettingsFile?: File
  attachableFiles: File[]
  entries: Array<{ key: string; label: string }>
}

type TranslateFn = (key: string, options?: Record<string, unknown>) => string

function resolveModalPresentation(
  batch: ChatExportPromptBatch,
  completedCount: number,
  t: TranslateFn
): ModalPresentation {
  if (batch.kind === 'chatbox-backup') {
    return {
      title: t('Chatbox backup detected'),
      description: t(
        'This file is a Chatbox backup. Import it in Settings → Data & Backup to restore your conversation history and continue chatting.'
      ),
      callout: null,
      primaryLabel: t('Go to Settings to import'),
      primaryMode: 'settings',
      pendingSettingsKind: 'chatbox-backup',
      pendingSettingsFile: batch.item.file,
      attachableFiles: batch.item.canAttachNormally ? [batch.item.file] : [],
      entries: [{ key: `${batch.item.file.name}-${batch.item.file.lastModified}-0`, label: batch.item.file.name }],
    }
  }

  if (batch.kind === 'deepseek-archive') {
    return {
      title: t('DeepSeek export detected'),
      description: t(
        'This file is a DeepSeek conversation export ({{count}} conversations). Import it in Settings → Data & Backup to restore your chat history.',
        { count: batch.item.detected.conversationCount }
      ),
      callout: null,
      primaryLabel: t('Go to Settings to import'),
      primaryMode: 'settings',
      pendingSettingsKind: 'deepseek-archive',
      pendingSettingsFile: batch.item.file,
      attachableFiles: batch.item.canAttachNormally ? [batch.item.file] : [],
      entries: [{ key: `${batch.item.file.name}-${batch.item.file.lastModified}-0`, label: batch.item.file.name }],
    }
  }

  if (batch.kind === 'chatbox-backup-metadata') {
    return {
      title: t('Backup metadata file detected'),
      description: t(
        'This file comes from an extracted Chatbox backup and does not contain conversation messages on its own. Please import the original .zip backup file in Settings, or select a conversation file inside the sessions/ folder.'
      ),
      callout: null,
      primaryLabel: t('Open Backup Settings'),
      primaryMode: 'settings',
      attachableFiles: batch.item.canAttachNormally ? [batch.item.file] : [],
      entries: [{ key: `${batch.item.file.name}-${batch.item.file.lastModified}-0`, label: batch.item.file.name }],
    }
  }

  const remaining = batch.items.slice(completedCount)
  const remainingCount = remaining.length
  const entries = remaining.map((item, index) => {
    const title = item.detected.sessionName.trim()
    return {
      key: `${item.file.name}-${item.file.lastModified}-${completedCount + index}`,
      label: title ? `${title} (${item.file.name})` : item.file.name,
    }
  })
  const attachableFiles = remaining.filter((item) => item.canAttachNormally).map((item) => item.file)
  const primaryLabel =
    remainingCount > 1
      ? t('Import {{count}} conversations', { count: remainingCount })
      : t('Import as new conversation')

  if (batch.kind === 'chatbox-session') {
    return {
      title: t('Chatbox conversation file detected'),
      description: t(
        'You can import this file directly as a new conversation to continue chatting. Existing conversations will not be overwritten.'
      ),
      callout: {
        tone: 'info',
        text: t(
          'For complete restoration including images and attachments, we recommend importing the full .zip backup in Settings → Data & Backup.'
        ),
        showSettingsAction: true,
      },
      primaryLabel,
      primaryMode: 'import',
      attachableFiles,
      entries,
    }
  }

  return {
    title: t('Exported HTML conversation detected'),
    description: t('You can recover this exported HTML chat into a new conversation to continue chatting.'),
    callout: {
      tone: 'warning',
      text: t(
        'Exported HTML files are intended for reading only. Importing here is a lossy recovery: messages and embedded images are preserved, while some formatting, thinking process, file attachments, and conversation settings may not be restored. For reliable migration, export and import a full .zip backup in Settings.'
      ),
      showSettingsAction: true,
    },
    primaryLabel,
    primaryMode: 'import',
    attachableFiles,
    entries,
  }
}

export function ChatExportImportModal({
  batch,
  onClose,
  onClearQueue,
  onImportComplete,
  onAttachNormally,
}: ChatExportImportModalProps) {
  const { t } = useTranslation()
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [completedResults, setCompletedResults] = useState<SingleSessionImportResult[]>([])

  useEffect(() => {
    setError(null)
    setCompletedResults([])
  }, [batch])

  if (!batch) return null

  const presentation = resolveModalPresentation(batch, completedResults.length, t)

  const handleClose = () => {
    if (importing) return
    setError(null)
    onClose()
  }

  const handleAttachNormally = () => {
    if (importing) return
    setError(null)
    onAttachNormally(presentation.attachableFiles)
    onClose()
  }

  const handleGoToSettings = () => {
    if (importing) return
    setError(null)
    if (presentation.pendingSettingsKind && presentation.pendingSettingsFile) {
      setPendingBackupImport({
        kind: presentation.pendingSettingsKind,
        file: presentation.pendingSettingsFile,
      })
    }
    if (onClearQueue) onClearQueue()
    else onClose()
    navigateToSettings('/data')
  }

  const handleImportSingleSessions = async () => {
    if (importing) return
    if (batch.kind !== 'chatbox-session' && batch.kind !== 'chatbox-html') return
    setImporting(true)
    setError(null)
    const results = [...completedResults]
    try {
      for (let index = completedResults.length; index < batch.items.length; index++) {
        const item = batch.items[index]
        const imported =
          batch.kind === 'chatbox-session'
            ? await rendererBackupService.importSessionFile(
                item.file,
                item.detected.kind as 'chatbox-session-jsonl' | 'chatbox-session-json'
              )
            : await rendererBackupService.importHtmlFile(item.file)
        results.push(imported)
        setCompletedResults([...results])
      }
      const totalMissingResources = results.reduce((sum, item) => sum + item.missingResources, 0)
      const first = results[0]
      if (results.length === 1 && first) {
        if (batch.kind === 'chatbox-html') {
          toastActions.add(
            t('Imported "{{name}}" as a new conversation (recovered from HTML).', { name: first.sessionName })
          )
        } else if (totalMissingResources > 0) {
          toastActions.add(
            t('Imported "{{name}}" as a new conversation. Some images or attachments were not included in this file.', {
              name: first.sessionName,
            })
          )
        } else {
          toastActions.add(t('Imported "{{name}}" as a new conversation.', { name: first.sessionName }))
        }
      } else if (results.length > 1) {
        if (batch.kind === 'chatbox-html') {
          toastActions.add(t('Imported {{count}} conversations from exported HTML files.', { count: results.length }))
        } else if (totalMissingResources > 0) {
          toastActions.add(
            t('Imported {{count}} conversations. Some images or attachments were not included in these files.', {
              count: results.length,
            })
          )
        } else {
          toastActions.add(t('Imported {{count}} conversations.', { count: results.length }))
        }
      }
      if (first) {
        if (onImportComplete) onImportComplete(first.sessionId)
        else switchCurrentSession(first.sessionId)
      }
      onClose()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(t('Import failed')))
    } finally {
      setImporting(false)
    }
  }

  return (
    <AdaptiveModal
      opened
      onClose={handleClose}
      centered
      size={540}
      title={presentation.title}
      closeOnClickOutside={!importing}
    >
      <Stack gap="sm" p="xs">
        <Text size="sm" className="leading-relaxed">
          {presentation.description}
        </Text>

        {presentation.callout && (
          <Alert
            variant="light"
            color={presentation.callout.tone === 'warning' ? 'chatbox-warning' : 'chatbox-brand'}
            icon={
              presentation.callout.tone === 'warning' ? <IconAlertTriangle size={18} /> : <IconInfoCircle size={18} />
            }
          >
            <Stack gap="xs" align="flex-start">
              <Text size="sm" className="leading-snug">
                {presentation.callout.text}
              </Text>
              {presentation.callout.showSettingsAction && (
                <Button variant="subtle" size="compact-xs" px={0} onClick={handleGoToSettings} disabled={importing}>
                  {t('Go to Settings')}
                </Button>
              )}
            </Stack>
          </Alert>
        )}

        <div className="rounded-md bg-chatbox-background-secondary px-sm py-xs">
          <Stack gap={4}>
            {presentation.entries.slice(0, 5).map((entry) => (
              <Text key={entry.key} size="xs" c="chatbox-secondary" className="truncate font-mono">
                {entry.label}
              </Text>
            ))}
            {presentation.entries.length > 5 && (
              <Text size="xs" c="chatbox-tertiary">
                {t('and {{count}} more files', { count: presentation.entries.length - 5 })}
              </Text>
            )}
          </Stack>
        </div>

        {error && (
          <Alert variant="light" color="chatbox-error" icon={<IconAlertTriangle size={18} />}>
            <Text size="sm">{error}</Text>
          </Alert>
        )}
      </Stack>

      <AdaptiveModal.Actions>
        <AdaptiveModal.CloseButton onClick={handleClose} disabled={importing} className="shrink-0" />
        {presentation.attachableFiles.length > 0 && (
          <Button variant="default" onClick={handleAttachNormally} disabled={importing} className="shrink-0">
            {t('Attach as file')}
          </Button>
        )}
        <Button
          onClick={
            presentation.primaryMode === 'settings' ? handleGoToSettings : () => void handleImportSingleSessions()
          }
          loading={importing}
          className="shrink-0"
        >
          {presentation.primaryLabel}
        </Button>
      </AdaptiveModal.Actions>
    </AdaptiveModal>
  )
}
