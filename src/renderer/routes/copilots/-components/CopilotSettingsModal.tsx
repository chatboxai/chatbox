import NiceModal, { useModal } from '@ebay/nice-modal-react'
import {
  Box,
  Button,
  Collapse,
  FileButton,
  Flex,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
  UnstyledButton,
} from '@mantine/core'
import { COPILOT_PROMPT_MAX_CHARS, type CopilotDetail } from '@shared/types'
import { IconCamera, IconChevronDown, IconChevronRight, IconUpload } from '@tabler/icons-react'
import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { v4 as uuidv4 } from 'uuid'
import { currentBlobStorage } from '@/adapters/CurrentBlobStorage'
import { AdaptiveModal } from '@/components/common/AdaptiveModal'
import { ScalableIcon } from '@/components/common/ScalableIcon'
import { handleImageInputAndSave, ImageInStorage } from '@/components/Image'
import { useCopilotMemory } from '@/hooks/useCopilots'
import { useIsSmallScreen } from '@/hooks/useScreenChange'
import { trackingEvent } from '@/packages/event'
import { StorageKeyGenerator } from '@/storage/StoreStorage'
import CopilotAvatar from './CopilotAvatar'
import { CopilotMemoriesList } from './CopilotMemoriesList'

const MAX_IMAGE_SIZE = 5 * 1024 * 1024 // 5MB

export interface CopilotSettingsModalProps {
  copilot?: CopilotDetail | null
  onSave: (copilot: CopilotDetail) => void
  onDelete?: (id: string) => void
  mode?: 'create' | 'edit'
}

const CopilotSettingsModal = NiceModal.create(
  ({ copilot, onSave, onDelete: _onDelete, mode = 'create' }: CopilotSettingsModalProps) => {
    const modal = useModal()
    const promptId = useId()
    const { t } = useTranslation()
    const isSmallScreen = useIsSmallScreen()
    const [formData, setFormData] = useState<CopilotDetail | null>(null)
    const [errors, setErrors] = useState<Record<string, string>>({})
    const { readEnabled: readCopilotMemoryEnabled, setEnabled: setCopilotMemory } = useCopilotMemory()
    const [memoryEnabled, setMemoryEnabled] = useState<boolean>()
    const [moreOpened, setMoreOpened] = useState(false)

    useEffect(() => {
      if (!modal.visible) return

      let active = true
      if (copilot) {
        setFormData({ ...copilot })
        setMemoryEnabled(undefined)
        setMoreOpened(Boolean(copilot.backgroundImage))
        readCopilotMemoryEnabled(copilot.id)
          .then((enabled) => {
            if (!active) return
            setMemoryEnabled(enabled)
            if (enabled) setMoreOpened(true)
          })
          .catch((error) => console.error('CopilotSettingsModal: failed to load memory ownership', error))
      } else {
        setFormData({
          id: uuidv4(),
          name: '',
          prompt: '',
          description: '',
        })
        setMemoryEnabled(false)
        setMoreOpened(false)
      }
      setErrors({})

      // Snapshot the switch when the modal opens; it is applied on save like every
      // other field, so later changes elsewhere must not overwrite the draft.
      return () => {
        active = false
      }
    }, [modal.visible, copilot, readCopilotMemoryEnabled])

    const updateField = <K extends keyof CopilotDetail>(field: K, value: CopilotDetail[K]) => {
      if (!formData) return
      setFormData({ ...formData, [field]: value })
      if (errors[field]) {
        setErrors({ ...errors, [field]: '' })
      }
    }

    const handleIconUpload = (file: File | null) => {
      if (!file || !formData) return
      if (file.size > MAX_IMAGE_SIZE) {
        setErrors((prev) => ({ ...prev, avatar: t('Support jpg or png file smaller than 5MB') }))

        return
      }
      const key = StorageKeyGenerator.picture(`copilot-icon:${formData.id}`)
      handleImageInputAndSave(
        file,
        key,
        () => {
          updateField('avatar', { type: 'storage-key', storageKey: key })
        },
        (k, v) => currentBlobStorage.set(k, v)
      )
    }

    const handleBackgroundUpload = (file: File | null) => {
      if (!file || !formData) return
      if (file.size > MAX_IMAGE_SIZE) {
        setErrors((prev) => ({ ...prev, backgroundImage: t('Support jpg or png file smaller than 5MB') }))
        return
      }
      const key = StorageKeyGenerator.picture(`copilot-bg:${formData.id}`)
      handleImageInputAndSave(
        file,
        key,
        () => {
          updateField('backgroundImage', { type: 'storage-key', storageKey: key })
        },
        (k, v) => currentBlobStorage.set(k, v)
      )
    }

    const validate = (): boolean => {
      if (!formData) return false
      const newErrors: Record<string, string> = {}

      if (!formData.name?.trim()) {
        newErrors.name = t('cannot be empty')
      }
      if (!formData.prompt?.trim()) {
        newErrors.prompt = t('cannot be empty')
      } else if (formData.prompt.trim().length > COPILOT_PROMPT_MAX_CHARS) {
        newErrors.prompt = t('Prompt cannot exceed {{max}} characters', { max: COPILOT_PROMPT_MAX_CHARS })
      }

      setErrors(newErrors)
      return Object.keys(newErrors).length === 0
    }

    const handleClose = () => {
      modal.resolve()
      modal.hide()
    }

    const handleSave = () => {
      if (!formData || memoryEnabled === undefined) return
      if (!validate()) return

      const trimmedData = {
        createdAt: Date.now(),
        ...formData,
        name: formData.name.trim(),
        prompt: formData.prompt.trim(),
        description: formData.description?.trim(),
        updatedAt: Date.now(),
      }

      onSave(trimmedData)
      setCopilotMemory({ id: trimmedData.id, name: trimmedData.name }, memoryEnabled)
      trackingEvent(mode === 'edit' ? 'edit_copilot' : 'create_copilot', { event_category: 'user' })
      modal.resolve(trimmedData)
      modal.hide()
    }

    if (!formData) return null

    const promptLength = (formData.prompt || '').length

    return (
      <AdaptiveModal
        opened={modal.visible}
        onClose={handleClose}
        title={mode === 'edit' ? t('Edit Copilot') : t('New Copilot')}
        centered
        size={560}
        radius={14}
        trapFocus={false}
      >
        <Stack gap={18}>
          <Stack gap={6}>
            <Flex gap={14} align="flex-start">
              <FileButton onChange={handleIconUpload} accept="image/png,image/jpeg">
                {(props) => (
                  <UnstyledButton {...props} aria-label={t('Upload icon')} className="flex-none">
                    <CopilotAvatar copilot={formData} size={64} radius={14}>
                      <span className="absolute -bottom-1 -right-1 flex h-6 w-6 items-center justify-center rounded-full bg-chatbox-background-primary text-chatbox-tint-secondary shadow-md">
                        <ScalableIcon icon={IconCamera} size={13} />
                      </span>
                    </CopilotAvatar>
                  </UnstyledButton>
                )}
              </FileButton>
              <Stack gap={8} className="min-w-0 flex-1">
                <TextInput
                  aria-label={t('Name') || ''}
                  placeholder={t('Name') || ''}
                  radius="md"
                  styles={{ input: { fontWeight: 500 } }}
                  value={formData.name || ''}
                  onChange={(e) => updateField('name', e.currentTarget.value)}
                  error={errors.name}
                  autoFocus={!isSmallScreen}
                />
                {/* A one-row autosizing textarea looks like an input but keeps line breaks in existing descriptions. */}
                <Textarea
                  aria-label={t('Description') || ''}
                  placeholder={t('One-line description (optional)') || ''}
                  radius="md"
                  autosize
                  minRows={1}
                  maxRows={4}
                  value={formData.description || ''}
                  onChange={(e) => updateField('description', e.currentTarget.value)}
                />
              </Stack>
            </Flex>
            {errors.avatar && (
              <Text size="xs" c="chatbox-error">
                {errors.avatar}
              </Text>
            )}
          </Stack>

          <Stack gap={6}>
            <Text fz={13} fw={600} component="label" htmlFor={promptId}>
              {t('Prompt')}
            </Text>
            <Box className="relative">
              <Textarea
                id={promptId}
                placeholder={t('Copilot Prompt Demo') || ''}
                radius="md"
                value={formData.prompt || ''}
                onChange={(e) => updateField('prompt', e.currentTarget.value)}
                error={errors.prompt}
                maxLength={COPILOT_PROMPT_MAX_CHARS}
                minRows={8}
                maxRows={14}
                autosize
                styles={{ input: { paddingBottom: 24, lineHeight: 1.6 } }}
              />
              {!errors.prompt && (
                <Text
                  fz={11}
                  c="chatbox-tertiary"
                  className="pointer-events-none absolute bottom-2 right-2.5 tabular-nums"
                >
                  {t('{{count}} characters', { count: promptLength })}
                </Text>
              )}
            </Box>
            <Text fz={12} c="chatbox-tertiary">
              {t('The copilot starts every chat with this text as its system prompt.')}
            </Text>
          </Stack>

          <Stack gap={12} pt={12} className="border-0 border-t border-solid border-chatbox-border-primary">
            <UnstyledButton
              onClick={() => setMoreOpened((value) => !value)}
              aria-expanded={moreOpened}
              className="flex items-center gap-1 self-start text-chatbox-tint-secondary"
            >
              <ScalableIcon icon={moreOpened ? IconChevronDown : IconChevronRight} size={14} />
              <Text span fz={13} fw={500} c="inherit">
                {t('More settings')}
              </Text>
            </UnstyledButton>
            <Collapse in={moreOpened}>
              <Stack gap={12}>
                <Flex justify="space-between" align="center" gap="md" wrap="nowrap">
                  <Stack gap={2} className="min-w-0">
                    <Text fz={14}>{t('Copilot Memory')}</Text>
                    <Text fz={12} c="chatbox-tertiary">
                      {t(
                        'All chats with this Copilot use its shared memory when on, or follow Global Memory when off.'
                      )}
                    </Text>
                  </Stack>
                  <Switch
                    checked={memoryEnabled ?? false}
                    disabled={memoryEnabled === undefined}
                    onChange={(e) => setMemoryEnabled(e.currentTarget.checked)}
                  />
                </Flex>
                {mode === 'edit' && <CopilotMemoriesList copilotId={formData.id} />}

                <Flex justify="space-between" align="center" gap="md" wrap="nowrap">
                  <Stack gap={2} className="min-w-0">
                    <Text fz={14}>{t('Chat background')}</Text>
                    <Text fz={12} c="chatbox-tertiary">
                      {t('Shown behind messages while this copilot is in use')}
                    </Text>
                    {errors.backgroundImage && (
                      <Text size="xs" c="chatbox-error">
                        {errors.backgroundImage}
                      </Text>
                    )}
                  </Stack>
                  <Flex align="center" gap={8} className="flex-none">
                    {formData.backgroundImage && (
                      <div className="h-7 w-7 overflow-hidden rounded-md border border-solid border-chatbox-border-primary">
                        {formData.backgroundImage.type === 'storage-key' ? (
                          <ImageInStorage
                            storageKey={formData.backgroundImage.storageKey}
                            className="h-full w-full object-cover object-center"
                          />
                        ) : (
                          <img src={formData.backgroundImage.url} alt="" className="h-full w-full object-cover" />
                        )}
                      </div>
                    )}
                    <FileButton onChange={handleBackgroundUpload} accept="image/png,image/jpeg">
                      {(props) => (
                        <Button
                          {...props}
                          variant="default"
                          size="compact-sm"
                          radius="md"
                          fz={12}
                          leftSection={<ScalableIcon icon={IconUpload} size={13} />}
                        >
                          {t('Upload')}
                        </Button>
                      )}
                    </FileButton>
                  </Flex>
                </Flex>
              </Stack>
            </Collapse>
          </Stack>
        </Stack>

        <div className="sticky bottom-0 z-[1] bg-chatbox-background-primary pb-xxs">
          <AdaptiveModal.Actions>
            <AdaptiveModal.CloseButton variant="default" color="chatbox-gray" onClick={handleClose} />
            <Button disabled={memoryEnabled === undefined} onClick={handleSave}>
              {mode === 'edit' ? t('Save') : t('Create')}
            </Button>
          </AdaptiveModal.Actions>
        </div>
      </AdaptiveModal>
    )
  }
)

export default CopilotSettingsModal
