import NiceModal, { useModal } from '@ebay/nice-modal-react'
import { Button, Flex, Stack, Textarea } from '@mantine/core'
import { TestId } from '@shared/automation/testids'
import type { MessageFeedbackReason, MessageRating } from '@shared/types'
import { IconCheck, IconPlus } from '@tabler/icons-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { rendererApplication } from '@/app/renderer-application'
import { AdaptiveModal } from '@/components/common/AdaptiveModal'
import { ScalableIcon } from '@/components/common/ScalableIcon'
import { cn } from '@/lib/utils'
import * as remote from '@/packages/remote'
import { settingsStore } from '@/stores/settingsStore'
import * as toastActions from '@/stores/toastActions'

interface MessageFeedbackProps {
  rating: MessageRating
  messageId: string
  sessionId: string
  messageTimestamp?: number
  modelId?: string
  aiProvider?: string
  error?: string
  requestId?: string
}

const MessageFeedback = NiceModal.create(
  ({ rating, messageId, sessionId, messageTimestamp, modelId, aiProvider, error, requestId }: MessageFeedbackProps) => {
    const modal = useModal()
    const { t } = useTranslation()
    const [reasons, setReasons] = useState<MessageFeedbackReason[]>([])
    const [comment, setComment] = useState('')

    const options: { id: MessageFeedbackReason; label: string }[] =
      rating === 'like'
        ? [
            { id: 'solved_problem', label: t('Solved my problem') },
            { id: 'followed_instructions', label: t('Followed my instructions') },
            { id: 'high_quality_output', label: t('Good code/output quality') },
            { id: 'fast_and_efficient', label: t('Fast and efficient') },
            { id: 'helpful_autonomy', label: t('Helpful autonomy') },
            { id: 'other', label: t('Other') },
          ]
        : [
            { id: 'not_solved', label: t("Didn't solve my problem") },
            { id: 'ignored_instructions', label: t("Didn't follow my instructions") },
            { id: 'incorrect_information', label: t('Incorrect information') },
            { id: 'low_quality_output', label: t('Poor code/output quality') },
            { id: 'slow_or_verbose', label: t('Too slow or verbose') },
            { id: 'unwanted_autonomy', label: t('Unhelpful autonomy') },
            { id: 'other', label: t('Other') },
          ]

    const toggleReason = (id: MessageFeedbackReason) =>
      setReasons((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))

    const onSubmit = () => {
      rendererApplication.sessions
        .updateMessage(sessionId, messageId, { feedback: rating })
        .catch((error) => console.error('Failed to save message feedback:', error))
      toastActions.add(t('Thanks for your feedback'))
      modal.hide()
      const includeError = rating === 'dislike' && Boolean(error)
      remote
        .recordMessageFeedback({
          event: rating,
          licenseKey: settingsStore.getState().licenseKey || undefined,
          metadata: {
            message_id: messageId,
            conversation_id: sessionId,
            message_timestamp: messageTimestamp,
            model_id: modelId,
            provider: aiProvider,
            reasons,
            comment: comment.trim() || undefined,
            ...(includeError ? { error, ...(requestId ? { request_id: requestId } : {}) } : {}),
          },
        })
        .catch((error) => console.error('Failed to record message feedback:', error))
    }

    return (
      <AdaptiveModal
        opened={modal.visible}
        onClose={modal.hide}
        onExitTransitionEnd={modal.remove}
        centered
        size="lg"
        title={t('Submit feedback')}
      >
        <Stack gap="md" data-testid={TestId.message.feedbackModal}>
          <Flex gap="xs" wrap="wrap">
            {options.map((option) => {
              const selected = reasons.includes(option.id)
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={selected}
                  data-testid={TestId.message.feedbackReason(option.id)}
                  onClick={() => toggleReason(option.id)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border border-solid px-3.5 py-1.5 text-sm transition-colors cursor-pointer',
                    selected
                      ? 'border-chatbox-tint-brand bg-chatbox-background-brand-secondary text-chatbox-tint-brand font-medium'
                      : 'border-chatbox-border-primary bg-transparent text-chatbox-tint-primary hover:bg-chatbox-background-gray-secondary'
                  )}
                >
                  <ScalableIcon icon={selected ? IconCheck : IconPlus} size={14} />
                  <span>{option.label}</span>
                </button>
              )
            })}
          </Flex>

          <Textarea
            autosize
            minRows={4}
            maxRows={8}
            maxLength={2000}
            placeholder={t('Tell us more (optional)') || undefined}
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            data-testid={TestId.message.feedbackComment}
          />
        </Stack>

        <AdaptiveModal.Actions>
          <Button onClick={onSubmit} data-testid={TestId.message.feedbackSubmit}>
            {t('Submit')}
          </Button>
        </AdaptiveModal.Actions>
      </AdaptiveModal>
    )
  }
)

export default MessageFeedback
