import NiceModal, { useModal } from '@ebay/nice-modal-react'
import { Button, Checkbox, Flex, Loader, NumberInput, Stack, Text, TextInput, UnstyledButton } from '@mantine/core'
import { TestId } from '@shared/automation/testids'
import { SystemProviders } from '@shared/defaults'
import { CLAUDE_IMAGE_OUTPUT_UNSUPPORTED } from '@shared/models/image-api-error'
import {
  API_STYLE_BY_PROVIDER_TYPE,
  CUSTOM_API_TYPE_NAMES,
  type CustomProviderApiType,
  providerTypeFromApiStyle,
  settingsWithModelApiStyle,
  withResolvedModelApiStyle,
} from '@shared/providers/api-style'
import type { ModelEditValues } from '@shared/providers/model-config'
import type { ProviderModelInfo } from '@shared/types'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { createModelDependencies } from '@/adapters'
import { AdaptiveSelect } from '@/components/AdaptiveSelect'
import { AdaptiveModal } from '@/components/common/AdaptiveModal'
import { AppTooltip as Tooltip } from '@/components/ui/tooltip'
import platform from '@/platform'
import { settingsStore, useSettingsStore } from '@/stores/settingsStore'
import { type ModelTestState, testModelCapabilities } from '@/utils/model-tester'

type ModelEditProps = { model?: ProviderModelInfo; providerId?: string; apiTypes?: CustomProviderApiType[] }

const ModelEdit = NiceModal.create((props: ModelEditProps) => {
  const modal = useModal()
  const { t } = useTranslation()

  const isNew = !props.model
  const [modelId, setModelId] = useState(props.model?.modelId || '')
  const [nickname, setNickname] = useState(props.model?.nickname || '')
  const [capabilities, setCapabilities] = useState(props.model?.capabilities || [])
  const [type, setType] = useState<ProviderModelInfo['type']>(props.model?.type || 'chat')
  const [imageGeneration, setImageGeneration] = useState(props.model?.imageGeneration ?? true)
  const [imageEditing, setImageEditing] = useState(props.model?.imageEditing ?? true)
  const customProviderType = useSettingsStore(
    (state) => state.customProviders?.find((provider) => provider.id === props.providerId)?.type
  )
  const [contextWindow, setContextWindow] = useState<number | undefined>(props.model?.contextWindow)
  const [maxOutput, setMaxOutput] = useState<number | undefined>(props.model?.maxOutput)
  const apiTypes = props.apiTypes ?? []
  const primaryApiType = apiTypes[0]
  const shownApiType = (model?: ProviderModelInfo) => {
    const requested = providerTypeFromApiStyle(model?.apiStyle)
    return requested && apiTypes.includes(requested) ? requested : primaryApiType
  }
  const [apiType, setApiType] = useState<CustomProviderApiType | undefined>(shownApiType(props.model))
  const [testState, setTestState] = useState<ModelTestState>({
    testing: false,
  })
  const testRun = useRef(0)
  const testAddedCapabilities = useRef(new Set<'vision' | 'tool_use'>())
  const editedApiStyle = (selected: CustomProviderApiType | undefined) =>
    selected && selected !== primaryApiType ? API_STYLE_BY_PROVIDER_TYPE[selected] : undefined

  const apiStyle = withResolvedModelApiStyle(
    { ...props.model, modelId, apiStyle: apiType ? API_STYLE_BY_PROVIDER_TYPE[apiType] : props.model?.apiStyle },
    {
      providerId: props.providerId,
      providerType: customProviderType ?? SystemProviders().find((provider) => provider.id === props.providerId)?.type,
    }
  ).apiStyle
  const discardTestResults = () => {
    testRun.current += 1
    const added = testAddedCapabilities.current
    if (added.size > 0) {
      setCapabilities((prev = []) => prev.filter((capability) => !added.has(capability as 'vision' | 'tool_use')))
    }
    testAddedCapabilities.current = new Set()
    setTestState({ testing: false })
  }

  const addTestedCapability = (capability: 'vision' | 'tool_use') => {
    setCapabilities((prev = []) => {
      if (prev.includes(capability)) return prev
      testAddedCapabilities.current.add(capability)
      return [...prev, capability]
    })
  }

  const handleApiTypeChange = (value: CustomProviderApiType) => {
    if (value === apiType) return
    discardTestResults()
    setApiType(value)
  }

  const typeOptions = [
    { value: 'chat', label: t('Chat')?.toString() ?? 'Chat' },
    { value: 'image', label: t('Image')?.toString() ?? 'Image' },
    { value: 'embedding', label: t('Embedding')?.toString() ?? 'Embedding' },
    { value: 'rerank', label: t('Rerank')?.toString() ?? 'Rerank' },
    { value: 'transcription', label: t('Speech recognition')?.toString() ?? 'Speech recognition' },
  ]

  useEffect(() => {
    setModelId(props.model?.modelId || '')
    setNickname(props.model?.nickname || '')
    setCapabilities(props.model?.capabilities || [])
    setType(props.model?.type || 'chat')
    setImageGeneration(props.model?.imageGeneration ?? true)
    setImageEditing(props.model?.imageEditing ?? true)
    setContextWindow(props.model?.contextWindow)
    setMaxOutput(props.model?.maxOutput)
    setApiType(shownApiType(props.model))
    testRun.current += 1
    testAddedCapabilities.current = new Set()
    setTestState({ testing: false })
  }, [props])

  const handleTestModel = async () => {
    if (!modelId || !props.providerId) return

    const run = ++testRun.current
    const providerId = props.providerId
    const savedSettings = settingsStore.getState()
    const settings =
      apiTypes.length > 1
        ? settingsWithModelApiStyle(savedSettings, providerId, modelId, editedApiStyle(apiType))
        : savedSettings
    const configs = await platform.getConfig()
    const dependencies = await createModelDependencies()

    await testModelCapabilities({
      providerId,
      modelId,
      settings,
      configs,
      dependencies,
      onStateChange: (state) => {
        if (run !== testRun.current) return
        setTestState(state)

        // Auto-enable capabilities based on test results
        if (state.visionTest?.status === 'success') addTestedCapability('vision')
        if (state.toolTest?.status === 'success') addTestedCapability('tool_use')
      },
    })
  }

  const handleCancel = () => {
    modal.resolve()
    modal.hide()
  }

  const handleSave = () => {
    const edited: ModelEditValues = {
      modelId,
      type,
      ...(type === 'image' ? { imageGeneration, imageEditing } : {}),
      nickname: nickname || undefined,
      capabilities,
      contextWindow,
      maxOutput,
      ...(apiTypes.length > 1 ? { apiStyle: editedApiStyle(apiType) } : {}),
    }
    modal.resolve(edited)
    modal.hide()
  }

  return (
    <AdaptiveModal
      keepMounted={false}
      opened={modal.visible}
      onClose={handleCancel}
      title={t('Edit Model')}
      centered={true}
      w={456}
    >
      <Stack data-testid={TestId.settings.providerModelEditor} gap="md">
        {/* Model ID & NickName */}
        <Stack gap="xs">
          <Flex align="center" gap="lg">
            <Stack gap={0}>
              <Text>{t('Model ID')}</Text>
              <Text className="select-none h-0 overflow-hidden opacity-0">{t('Nickname')}</Text>
            </Stack>
            <TextInput
              data-testid={TestId.settings.providerModelEditorId}
              disabled={!isNew}
              flex={1}
              value={modelId}
              onChange={(e) => setModelId(e.currentTarget.value)}
            />
          </Flex>
          <Flex align="center" gap="lg">
            <Stack gap={0}>
              <Text className="select-none h-0 overflow-hidden opacity-0">{t('Model ID')}</Text>
              <Text>{t('Nickname')}</Text>
            </Stack>
            <TextInput
              data-testid={TestId.settings.providerModelEditorNickname}
              placeholder={String(t('optional') ?? 'optional')}
              flex={1}
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
            />
          </Flex>
        </Stack>

        {/* Model Type */}
        <Stack gap="xs">
          <Text fw="600">{t('Model Type')}</Text>
          <AdaptiveSelect
            classNames={{ dropdown: 'pointer-events-auto' }}
            comboboxProps={{ withinPortal: false }}
            allowDeselect={false}
            styles={{
              label: {
                fontWeight: 400,
              },
            }}
            data={typeOptions}
            value={type}
            onChange={(v) => setType(v as ProviderModelInfo['type'])}
          />
          {type === 'image' && apiStyle === 'anthropic' && (
            <Text size="sm" c="chatbox-secondary">
              {t(CLAUDE_IMAGE_OUTPUT_UNSUPPORTED)}
            </Text>
          )}
          {type === 'image' && apiStyle === 'openai-responses' && (
            <Text size="sm" c="chatbox-secondary">
              {t(
                'Responses image generation requires a mainline model that supports the image_generation tool. Dedicated GPT Image and DALL-E model IDs use the provider’s Images API.'
              )}
            </Text>
          )}
        </Stack>

        {apiTypes.length > 1 && (
          <Stack gap="xs">
            <Text fw="600">{t('API Mode')}</Text>
            <AdaptiveSelect
              classNames={{ dropdown: 'pointer-events-auto' }}
              comboboxProps={{ withinPortal: false }}
              allowDeselect={false}
              data={apiTypes.map((value) => ({ value, label: CUSTOM_API_TYPE_NAMES[value] }))}
              value={apiType}
              onChange={(value) => {
                const selected = apiTypes.find((candidate) => candidate === value)
                if (selected) handleApiTypeChange(selected)
              }}
            />
          </Stack>
        )}

        {/* Capabilities */}
        {type === 'image' && (
          <Stack gap="xs">
            <Text fw="600">{t('Capabilities')}</Text>
            <Flex align="center" gap="md" wrap="wrap">
              <Checkbox
                label={t('Image Generation')}
                checked={imageGeneration}
                onChange={(event) => setImageGeneration(event.currentTarget.checked)}
              />
              <Checkbox
                label={t('Image Editing')}
                checked={imageEditing}
                onChange={(event) => setImageEditing(event.currentTarget.checked)}
              />
            </Flex>
          </Stack>
        )}
        {type === 'chat' && (
          <Stack gap="xs">
            <Text fw="600">{t('Capabilities')}</Text>
            <Flex align="center" gap="md">
              <Checkbox
                flex={1}
                label={t('Vision')}
                checked={capabilities?.includes('vision')}
                onChange={(e) => {
                  const checked = e.currentTarget.checked
                  testAddedCapabilities.current.delete('vision')
                  if (checked) {
                    setCapabilities([...(capabilities || []), 'vision'])
                  } else {
                    setCapabilities([...(capabilities?.filter((c) => c !== 'vision') || [])])
                  }
                }}
              />
              <Checkbox
                flex={1}
                label={t('Reasoning')}
                checked={capabilities?.includes('reasoning')}
                onChange={(e) => {
                  const checked = e.currentTarget.checked
                  if (checked) {
                    setCapabilities([...(capabilities || []), 'reasoning'])
                  } else {
                    setCapabilities([...(capabilities?.filter((c) => c !== 'reasoning') || [])])
                  }
                }}
              />
              <Checkbox
                data-testid={TestId.settings.providerModelEditorToolUse}
                flex={1}
                label={t('Tool use')}
                checked={capabilities?.includes('tool_use')}
                onChange={(e) => {
                  const checked = e.currentTarget.checked
                  testAddedCapabilities.current.delete('tool_use')
                  if (checked) {
                    setCapabilities([...(capabilities || []), 'tool_use'])
                  } else {
                    setCapabilities([...(capabilities?.filter((c) => c !== 'tool_use') || [])])
                  }
                }}
              />
            </Flex>
          </Stack>
        )}

        {/* Context Window and Max Output */}
        <Stack gap="xs">
          <Text fw="600">{t('Advanced Settings')}</Text>
          <Flex gap="md">
            <Stack gap="xs" flex={1}>
              <Text size="sm">{t('Context Window')}</Text>
              <NumberInput
                placeholder={String(t('e.g. 128000'))}
                value={contextWindow}
                onChange={(value) => setContextWindow(typeof value === 'number' ? value : undefined)}
                min={1}
                max={10_000_000}
                step={1000}
                thousandSeparator=","
                clampBehavior="strict"
              />
            </Stack>
            <Stack gap="xs" flex={1}>
              <Text size="sm">{t('Max Output Tokens')}</Text>
              <NumberInput
                placeholder={String(t('e.g. 4096'))}
                value={maxOutput}
                onChange={(value) => setMaxOutput(typeof value === 'number' ? value : undefined)}
                min={1}
                max={1_000_000}
                step={100}
                thousandSeparator=","
                clampBehavior="strict"
              />
            </Stack>
          </Flex>
        </Stack>

        <AdaptiveModal.Actions>
          {testState.basicTest?.status === 'success' ? (
            <Text c="chatbox-success" className="text-center">
              {t('Test successful')}
            </Text>
          ) : testState.basicTest?.status === 'error' ? (
            <Tooltip label={testState.basicTest.error} multiline maw={300} zIndex={3000} openOnTouch>
              <UnstyledButton
                type="button"
                c="chatbox-error"
                style={{ cursor: 'help', textAlign: 'center' }}
                className="inline-block"
              >
                {t('Test failed')}
              </UnstyledButton>
            </Tooltip>
          ) : null}
          <AdaptiveModal.CloseButton onClick={handleCancel} />
          <Button variant="light" onClick={handleTestModel}>
            {testState.testing ? <Loader size="xs" /> : t('Test Model')}
          </Button>
          <Button data-testid={TestId.settings.providerModelEditorSave} onClick={handleSave}>
            {t('Save')}
          </Button>
        </AdaptiveModal.Actions>
      </Stack>
    </AdaptiveModal>
  )
})

export default ModelEdit
