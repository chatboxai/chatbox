import { isAbortError } from '@chatbox/core/utils/abort'
import NiceModal, { useModal } from '@ebay/nice-modal-react'
import { Alert, Button, Checkbox, Stack, Text } from '@mantine/core'
import { TestId } from '@shared/automation/testids'
import type { ExportChatFormat, ExportChatScope } from '@shared/types'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AdaptiveSelect } from '@/components/AdaptiveSelect'
import { AdaptiveModal } from '@/components/common/AdaptiveModal'
import { useRouteSessionId } from '@/navigation'
import { exportSessionChat } from '@/stores/session/export'

const ExportChat = NiceModal.create(({ thread }: { thread?: { sessionId: string; threadId: string } }) => {
  const modal = useModal()
  const { t } = useTranslation()
  const [scope, setScope] = useState<ExportChatScope>('all_threads')
  const [format, setFormat] = useState<ExportChatFormat>('HTML')
  const [includeAllBranches, setIncludeAllBranches] = useState(false)
  const [finalAnswersOnly, setFinalAnswersOnly] = useState(false)
  const [controller, setController] = useState<AbortController | null>(null)
  const [processed, setProcessed] = useState(0)
  const [saving, setSaving] = useState(false)
  const isExporting = controller !== null
  const [exportError, setExportError] = useState<string | null>(null)

  const currentSessionId = useRouteSessionId()
  const closeModal = () => {
    setExportError(null)
    setIncludeAllBranches(false)
    setFinalAnswersOnly(false)
    modal.resolve()
    modal.hide()
  }
  const onExport = async () => {
    const sessionId = thread?.sessionId ?? currentSessionId
    if (!sessionId || isExporting) {
      return
    }
    const operation = new AbortController()
    setController(operation)
    setProcessed(0)
    setSaving(false)
    setExportError(null)
    try {
      await exportSessionChat(sessionId, thread ? { threadId: thread.threadId } : scope, format, includeAllBranches, {
        finalAnswersOnly,
        signal: operation.signal,
        onProgress: setProcessed,
        onSaving: () => setSaving(true),
      })
      closeModal()
    } catch (error) {
      if (!isAbortError(error)) setExportError(error instanceof Error ? error.message : String(error))
    } finally {
      setController(null)
      setSaving(false)
    }
  }

  return (
    <AdaptiveModal
      opened={modal.visible}
      onClose={() => !isExporting && closeModal()}
      dismissible={!isExporting}
      centered
      title={t('Export Chat')}
    >
      <Stack data-testid={TestId.session.exportDialog} gap="md" p="sm">
        <div className="rounded-lg border border-solid border-chatbox-border-warning bg-chatbox-background-warning-secondary px-sm py-xs">
          <Text size="sm" c="chatbox-warning" className="leading-snug">
            {t('Exported chats are for reading only.')}
          </Text>
        </div>
        {!thread && (
          <AdaptiveSelect
            disabled={isExporting}
            label={t('Scope')}
            classNames={{ dropdown: 'pointer-events-auto' }}
            data={['all_threads', 'current_thread'].map((scope) => ({
              label: t((scope.charAt(0).toUpperCase() + scope.slice(1).toLowerCase()).split('_').join(' ')),
              value: scope,
            }))}
            value={scope}
            onChange={(e) => e && setScope(e as ExportChatScope)}
          />
        )}

        <AdaptiveSelect
          disabled={isExporting}
          label={t('Format')}
          classNames={{ dropdown: 'pointer-events-auto' }}
          data={['Markdown', 'TXT', 'HTML']}
          value={format}
          onChange={(e) => e && setFormat(e as ExportChatFormat)}
        />

        <Checkbox
          disabled={isExporting}
          label={t('Export all branches')}
          checked={includeAllBranches}
          onChange={(event) => setIncludeAllBranches(event.currentTarget.checked)}
        />
        <Checkbox
          disabled={isExporting}
          label={t('Only include final answers in assistant replies')}
          checked={finalAnswersOnly}
          onChange={(event) => setFinalAnswersOnly(event.currentTarget.checked)}
        />
        {isExporting && (
          <Text role="status" size="sm">
            {saving
              ? t('Saving file...')
              : processed
                ? t('Messages processed: {{messages}}', { messages: processed })
                : t('Exporting...')}
          </Text>
        )}
        {exportError !== null && (
          <Alert color="chatbox-error" title={t('Export failed')}>
            {exportError}
          </Alert>
        )}
      </Stack>

      <AdaptiveModal.Actions>
        {controller ? (
          <Button color="chatbox-gray" variant="light" disabled={saving} onClick={() => controller.abort()}>
            {t('Cancel')}
          </Button>
        ) : (
          <AdaptiveModal.CloseButton onClick={closeModal} />
        )}
        <Button onClick={onExport} loading={isExporting}>
          {t('Export')}
        </Button>
      </AdaptiveModal.Actions>
    </AdaptiveModal>
  )
})

export default ExportChat
