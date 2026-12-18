import type { MessageRemovalScope } from '@chatbox/core/ports'
import NiceModal, { useModal } from '@ebay/nice-modal-react'
import { Button, Stack, Text } from '@mantine/core'
import { TestId } from '@shared/automation/testids'
import { useTranslation } from 'react-i18next'
import { AdaptiveModal } from '@/components/common/AdaptiveModal'

export type DeleteMessageScopeResult = MessageRemovalScope | null

const DeleteMessageScope = NiceModal.create(() => {
  const modal = useModal()
  const { t } = useTranslation()

  const close = (result: DeleteMessageScopeResult) => {
    modal.resolve(result)
    void modal.hide()
  }

  return (
    <AdaptiveModal opened={modal.visible} onClose={() => close(null)} centered title={t('Delete message')}>
      <Stack gap="md" data-testid={TestId.message.deleteScopeDialog}>
        <Text size="sm" c="chatbox-secondary">
          {t('This message is at a branch point. Choose what to delete.')}
        </Text>
        <Stack gap="sm">
          <Stack gap={4}>
            <Button
              color="chatbox-error"
              variant="light"
              data-testid={TestId.message.actionDeleteConfirm}
              onClick={() => close('message')}
            >
              {t('Delete this message only')}
            </Button>
            <Text size="xs" c="chatbox-tertiary">
              {t('Messages after it move up to the message above. All branches are kept.')}
            </Text>
          </Stack>
          <Stack gap={4}>
            <Button
              color="chatbox-error"
              data-testid={TestId.message.actionDeleteFollowingConfirm}
              onClick={() => close('subtree')}
            >
              {t('Delete this and all following messages')}
            </Button>
            <Text size="xs" c="chatbox-tertiary">
              {t("Also deletes every branch below this message, including branches that aren't shown.")}
            </Text>
          </Stack>
        </Stack>
      </Stack>
      <AdaptiveModal.Actions>
        <AdaptiveModal.CloseButton onClick={() => close(null)}>{t('Cancel')}</AdaptiveModal.CloseButton>
      </AdaptiveModal.Actions>
    </AdaptiveModal>
  )
})

export default DeleteMessageScope
