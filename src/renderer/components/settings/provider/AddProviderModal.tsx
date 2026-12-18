import { Button, Flex, Stack, Text, TextInput, UnstyledButton } from '@mantine/core'
import { TestId } from '@shared/automation/testids'
import { PROVIDER_DIRECTORY_BROWSE_ENABLED } from '@shared/provider-directory/availability'
import { ModelProviderType } from '@shared/types'
import { IconBuildingStore, IconChevronRight } from '@tabler/icons-react'
import { useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { v4 as uuidv4 } from 'uuid'
import { AdaptiveSelect } from '@/components/AdaptiveSelect'
import { AdaptiveModal } from '@/components/common/AdaptiveModal'
import { ScalableIcon } from '@/components/common/ScalableIcon'
import { useStoreReview } from '@/hooks/useStoreReview'
import { useSettingsStore } from '@/stores/settingsStore'

interface AddProviderModalProps {
  opened: boolean
  onClose: () => void
}

export function AddProviderModal({ opened, onClose }: AddProviderModalProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const hideForStoreReview = useStoreReview()
  const setSettings = useSettingsStore((s) => s.setSettings)
  const customProviders = useSettingsStore((s) => s.customProviders)
  const [newProviderName, setNewProviderName] = useState('')
  const [newProviderMode, setNewProviderMode] = useState<ModelProviderType>(ModelProviderType.OpenAI)

  const handleAddProvider = () => {
    const pid = `custom-provider-${uuidv4()}`
    setSettings({
      customProviders: [
        ...(customProviders || []),
        {
          id: pid,
          name: newProviderName,
          type: newProviderMode,
          isCustom: true,
        },
      ],
    })
    onClose()
    navigate({
      to: '/settings/provider/$providerId',
      params: {
        providerId: pid,
      },
    })
  }

  return (
    <AdaptiveModal size="sm" opened={opened} onClose={onClose} centered title={t('Add provider')}>
      <Stack gap="xs">
        {!hideForStoreReview && PROVIDER_DIRECTORY_BROWSE_ENABLED && (
          <UnstyledButton
            onClick={() => {
              onClose()
              navigate({ to: '/settings/provider/directory' })
            }}
            className="rounded-lg border border-solid border-chatbox-border-primary bg-chatbox-background-secondary px-3 py-2.5 hover:bg-chatbox-background-gray-secondary"
            mb="xs"
          >
            <Flex align="center" gap="sm">
              <ScalableIcon icon={IconBuildingStore} size={22} className="text-chatbox-tint-brand shrink-0" />
              <Flex direction="column" flex={1} miw={0}>
                <Text fz={14} fw={600}>
                  {t('Browse provider directory')}
                </Text>
                <Text fz={12} c="chatbox-tertiary">
                  {t('Import a listed API provider in one step and enter only your own API key.')}
                </Text>
              </Flex>
              <ScalableIcon icon={IconChevronRight} size={18} className="text-chatbox-tint-tertiary shrink-0" />
            </Flex>
          </UnstyledButton>
        )}
        <Text>{t('Name')}</Text>
        <TextInput
          data-testid={TestId.settings.addProviderName}
          value={newProviderName}
          onChange={(e) => setNewProviderName(e.currentTarget.value)}
          required
          error={!newProviderName.trim() ? t('Name is required') : ''}
        />
        <Text>{t('API Mode')}</Text>
        <AdaptiveSelect
          data-testid={TestId.settings.addProviderApiMode}
          value={newProviderMode}
          classNames={{ dropdown: 'pointer-events-auto' }}
          onChange={(value) => setNewProviderMode(value as ModelProviderType)}
          data={[
            {
              value: ModelProviderType.OpenAI,
              label: t('OpenAI API Compatible'),
            },
            {
              value: ModelProviderType.OpenAIResponses,
              label: t('OpenAI Responses API Compatible'),
            },
            {
              value: ModelProviderType.Claude,
              label: t('Claude API Compatible'),
            },
            {
              value: ModelProviderType.Gemini,
              label: t('Google Gemini API Compatible'),
            },
          ]}
        />
        <AdaptiveModal.Actions>
          <AdaptiveModal.CloseButton onClick={onClose} />
          <Button
            data-testid={TestId.settings.addProviderSubmit}
            onClick={handleAddProvider}
            disabled={!newProviderName.trim()}
          >
            {t('Add')}
          </Button>
        </AdaptiveModal.Actions>
      </Stack>
    </AdaptiveModal>
  )
}
