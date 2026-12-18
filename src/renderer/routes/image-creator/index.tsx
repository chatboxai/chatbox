import NiceModal from '@ebay/nice-modal-react'
import {
  ActionIcon,
  Box,
  Button,
  Flex,
  Loader,
  Menu,
  ScrollArea,
  Stack,
  Text,
  Textarea,
  UnstyledButton,
} from '@mantine/core'
import { TestId } from '@shared/automation/testids'
import {
  getImageConversationHistoryRecord,
  groupImageGenerationConversations,
} from '@shared/image-generation-conversations'
import type { ImageGeneration, ImageGenerationModel } from '@shared/types'
import { ModelProviderEnum } from '@shared/types'
import {
  IconArrowUp,
  IconAspectRatio,
  IconChevronDown,
  IconHistory,
  IconLayoutSidebarRight,
  IconPhotoPlus,
  IconPlus,
  IconSparkles,
} from '@tabler/icons-react'
import { createFileRoute } from '@tanstack/react-router'
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { v4 as uuid } from 'uuid'
import { JK_PAGE_NAMES } from '@/analytics/jk-events'
import { ChatboxWelcomeCard } from '@/components/common/ChatboxWelcomeCard'
import { ErrorNotice } from '@/components/common/ErrorNotice'
import { ICON_SIZE, ICON_STROKE_WIDTH, IconButton } from '@/components/common/IconButton'
import { ScalableIcon } from '@/components/common/ScalableIcon'
import { type ImageModelPurpose, ImageModelSelect, type ImageModelSelectSection } from '@/components/ImageModelSelect'
import {
  INPUT_SURFACE_CLASS_NAME,
  INPUT_SURFACE_STYLE,
  SEND_BUTTON_BLOCKED_CLASS,
} from '@/components/InputBox/inputSurface'
import Page from '@/components/layout/Page'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useHomeWelcomeCardMode } from '@/hooks/useHomeWelcomeCardMode'
import { type ImageModelGroup, useImageModelGroups } from '@/hooks/useImageModelGroups'
import { useProviders } from '@/hooks/useProviders'
import { useIsSmallScreen } from '@/hooks/useScreenChange'
import { getLogger } from '@/lib/utils'
import { resumeImageGenerationWithFollowUp } from '@/packages/chatbox-cli/image-task-follow-up'
import {
  cancelGeneration,
  createAndGenerate,
  deleteRecord,
  retryGeneration,
  useCurrentGeneratingId,
  useImageGenerationConversationRecords,
  useImageGenerationRecord,
} from '@/stores/imageGenerationActions'
import { imageGenerationStore, useCurrentRecordId } from '@/stores/imageGenerationStore'
import { lastUsedModelStore, useLastUsedModelStore } from '@/stores/lastUsedModelStore'
import { settingsStore, useSettingsStore } from '@/stores/settingsStore'
import * as toastActions from '@/stores/toastActions'
import { ConversationTimeline } from './-components/ConversationTimeline'
import { HISTORY_PANEL_WIDTH } from './-components/constants'
import { EmptyState } from './-components/EmptyState'
import { getImageCreatorInput } from './-components/edit-input'
import { HistoryPanel } from './-components/HistoryPanel'
import { MobileHistoryDrawer, MobileModelDrawer, MobileRatioDrawer } from './-components/MobileDrawers'
import {
  getHistoryImageModelDisplayName as resolveHistoryImageModelDisplayName,
  getImageModelDisplayName as resolveImageModelDisplayName,
} from './-components/model-display-name'
import {
  getImageModelRatioOptions,
  resolveImageModelSelection,
  resolveImageRatioSelection,
} from './-components/model-selection'
import { ReferenceImagesPreview } from './-components/ReferenceImagesPreview'
import { restoreRecordDraft } from './-hooks/recordDraft'
import { useReferenceImageDraft } from './-hooks/useReferenceImageDraft'

const log = getLogger('image-creator')

export const Route = createFileRoute('/image-creator/')({
  component: ImageCreatorPage,
})

/* ============================================
   Input Toolbar (Model/Ratio/Reference buttons)
   ============================================ */

interface InputToolbarProps {
  isSmallScreen: boolean
  modelGroups: ImageModelGroup[]
  modelSections: ImageModelSelectSection[]
  modelDisplayName: string
  selectedRatio: string
  ratioOptions: string[]
  onModelDrawerOpen: () => void
  onRatioDrawerOpen: () => void
  onRatioSelect: (ratio: string) => void
  onModelSelect: (provider: string, model: string, purpose?: ImageModelPurpose) => void
  onAddReference: () => void
  /** The send button, at the end of the row as in the chat composer. */
  trailing: ReactNode
}

/** 30px toolbar pills, matching the chat composer's toolbar. */
const TOOL_PILL_CLASS =
  'flex h-[30px] items-center gap-1 rounded-md px-2 text-chatbox-tint-secondary transition-colors hover:bg-chatbox-background-secondary'

function InputToolbar({
  isSmallScreen,
  modelGroups,
  modelSections,
  modelDisplayName,
  selectedRatio,
  ratioOptions,
  onModelDrawerOpen,
  onRatioDrawerOpen,
  onRatioSelect,
  onModelSelect,
  onAddReference,
  trailing,
}: InputToolbarProps) {
  const { t } = useTranslation()
  const ratioLabel = selectedRatio === 'auto' ? t('Auto ratio') : selectedRatio

  const modelPill = (
    <UnstyledButton
      onClick={isSmallScreen ? onModelDrawerOpen : undefined}
      className={`${TOOL_PILL_CLASS} min-w-0 bg-chatbox-background-secondary`}
    >
      <IconSparkles size={16} className="flex-none" />
      <Text size="sm" c="inherit" className="max-w-[96px] truncate sm:max-w-[160px]">
        {modelDisplayName}
      </Text>
      <IconChevronDown size={14} className="flex-none text-chatbox-tint-tertiary" />
    </UnstyledButton>
  )

  const ratioPill = (
    <UnstyledButton onClick={isSmallScreen ? onRatioDrawerOpen : undefined} className={`${TOOL_PILL_CLASS} min-w-0`}>
      <IconAspectRatio size={16} className="flex-none" />
      <Text size="sm" c="inherit" className="truncate">
        {ratioLabel}
      </Text>
      <IconChevronDown size={14} className="flex-none text-chatbox-tint-tertiary" />
    </UnstyledButton>
  )

  return (
    <Flex align="center" gap={4} className="w-full shrink-0">
      {isSmallScreen ? (
        modelPill
      ) : (
        <ImageModelSelect modelGroups={modelGroups} sections={modelSections} onSelect={onModelSelect}>
          {modelPill}
        </ImageModelSelect>
      )}

      {isSmallScreen ? (
        ratioPill
      ) : (
        <Menu position="top" withinPortal shadow="md" radius="lg">
          <Menu.Target>{ratioPill}</Menu.Target>
          <Menu.Dropdown className="!rounded-lg" style={{ minWidth: 100 }}>
            {ratioOptions.map((ratio) => (
              <Menu.Item key={ratio} onClick={() => onRatioSelect(ratio)} className="!rounded-lg">
                <Text size="sm" fw={500} ta="center">
                  {ratio === 'auto' ? t('Auto ratio') : ratio}
                </Text>
              </Menu.Item>
            ))}
          </Menu.Dropdown>
        </Menu>
      )}

      <UnstyledButton
        onClick={onAddReference}
        aria-label={t('Add Reference Image')}
        title={t('Add Reference Image') || ''}
        className={`${TOOL_PILL_CLASS} flex-none`}
      >
        <IconPhotoPlus size={16} className="flex-none" />
        {!isSmallScreen && (
          <Text size="sm" c="inherit" className="whitespace-nowrap">
            {t('Add Reference Image')}
          </Text>
        )}
      </UnstyledButton>

      <div className="ml-auto flex-none">{trailing}</div>
    </Flex>
  )
}

/* ============================================
   Main Page Component
   ============================================ */

export function ImageCreatorPage() {
  const { t } = useTranslation()
  const isSmallScreen = useIsSmallScreen()
  const { providers } = useProviders()
  const imageModelGroups = useImageModelGroups()
  const welcomeCardMode = useHomeWelcomeCardMode()

  const [prompt, setPrompt] = useState('')
  const [editedRecord, setEditedRecord] = useState<ImageGeneration | null>(null)
  const {
    images: referenceImages,
    upload: handleImageUpload,
    addReference: handleUseAsReference,
    removeReference: handleRemoveReferenceImage,
    replace: replaceReferenceImages,
    clear: clearReferenceImages,
    beginSubmission,
  } = useReferenceImageDraft()
  const picture = useLastUsedModelStore((state) => state.picture)
  const pictureEditing = useLastUsedModelStore((state) => state.pictureEditing)
  const [showHistory, setShowHistory] = useState(false)
  const [showMobileHistory, setShowMobileHistory] = useState(false)
  const generationSelection = resolveImageModelSelection(
    imageModelGroups,
    picture?.provider ?? ModelProviderEnum.ChatboxAI,
    picture?.modelId ?? ''
  )
  const preferredEditingModel = pictureEditing ?? picture
  const editingSelection = resolveImageModelSelection(
    imageModelGroups,
    preferredEditingModel?.provider ?? '',
    preferredEditingModel?.modelId ?? '',
    'editing'
  )
  const [selectedRatio, setSelectedRatio] = useState<string>('auto')
  const [showModelDrawer, setShowModelDrawer] = useState(false)
  const [showRatioDrawer, setShowRatioDrawer] = useState(false)

  const currentGeneratingId = useCurrentGeneratingId()
  const currentRecordId = useCurrentRecordId()
  const { data: currentRecord } = useImageGenerationRecord(currentRecordId)

  const {
    data: conversationRecords,
    isLoading: historyLoading,
    error: historyError,
    refetch: reloadHistory,
  } = useImageGenerationConversationRecords()
  const [historyLimit, setHistoryLimit] = useState(20)
  const conversations = useMemo(() => {
    const records = new Map((conversationRecords ?? []).map((record) => [record.id, record]))
    if (currentRecord) records.set(currentRecord.id, currentRecord)
    return groupImageGenerationConversations([...records.values()])
  }, [conversationRecords, currentRecord])
  const currentConversation = conversations.find((conversation) =>
    conversation.records.some((record) => record.id === currentRecordId)
  )
  const latestRecord = currentConversation?.latest ?? currentRecord
  const historyCache = useMemo(
    () => conversations.slice(0, historyLimit).map(getImageConversationHistoryRecord),
    [conversations, historyLimit]
  )
  const hasNextPage = conversations.length > historyLimit
  const isFetchingNextPage = false

  const isCurrentlyGenerating = currentGeneratingId !== null
  const isRecordLoading = !!currentRecordId && (!currentRecord || historyLoading || !!historyError)
  const isEditing =
    referenceImages.length > 0 ||
    (!editedRecord && (!!latestRecord?.generatedImages.length || !!latestRecord?.referenceImages.length))
  const selection = isEditing ? editingSelection : generationSelection
  const selectedProvider = selection?.provider ?? ''
  const selectedModel = selection?.model ?? ''
  const modelSections: ImageModelSelectSection[] = [
    {
      purpose: 'generation',
      label: t<string>('Image Generation'),
      selectedModel: generationSelection
        ? { provider: generationSelection.provider, modelId: generationSelection.model }
        : undefined,
    },
    {
      purpose: 'editing',
      label: t<string>('Image Editing'),
      selectedModel: editingSelection
        ? { provider: editingSelection.provider, modelId: editingSelection.model }
        : undefined,
    },
  ]
  const selectedModelCapabilities = useMemo(
    () =>
      imageModelGroups
        .find((group) => group.providerId === selectedProvider)
        ?.models.find((model) => model.modelId === selectedModel)?.capabilities,
    [imageModelGroups, selectedProvider, selectedModel]
  )
  const ratioOptions = useMemo(
    () => getImageModelRatioOptions(selectedModel, selectedModelCapabilities),
    [selectedModel, selectedModelCapabilities]
  )

  const hadHistory = useRef(false)
  useEffect(() => {
    if (historyCache.length > 0 && !hadHistory.current) setShowHistory(true)
    hadHistory.current = historyCache.length > 0
  }, [historyCache.length])

  const gameEnabled = useSettingsStore((s) => s.enableImageGenerationGame)
  // A run left 'generating' by an earlier session has nothing behind it and keeps the shimmer. A record whose run
  // started here keeps its game until its images arrive, which can be a moment after the run reports it is done.
  const [startedRecordId, setStartedRecordId] = useState<string | null>(null)
  if (currentGeneratingId && currentGeneratingId !== startedRecordId) setStartedRecordId(currentGeneratingId)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const timelineRef = useRef<HTMLDivElement>(null)
  const followLatest = useRef(true)

  useEffect(() => {
    followLatest.current = true
    if (currentConversation?.id) viewportRef.current?.scrollTo?.({ top: viewportRef.current.scrollHeight })
  }, [currentConversation?.id])

  useEffect(() => {
    const content = timelineRef.current
    if (!content) return
    const observer = new ResizeObserver(() => {
      const viewport = viewportRef.current
      if (viewport && followLatest.current) viewport.scrollTo?.({ top: viewport.scrollHeight })
    })
    observer.observe(content)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    setSelectedRatio((prev) => resolveImageRatioSelection(prev, ratioOptions))
  }, [ratioOptions])

  const handleModelSelect = useCallback(
    (provider: string, model: string, purpose: ImageModelPurpose = 'generation') => {
      if (purpose === 'editing') lastUsedModelStore.getState().setPictureEditingModel(provider, model)
      else lastUsedModelStore.getState().setPictureModel(provider, model)
    },
    []
  )

  const handleSubmit = useCallback(
    async (quickPrompt?: string) => {
      const submittedPrompt = quickPrompt ?? prompt
      if (!submittedPrompt.trim() || isCurrentlyGenerating || isRecordLoading) return
      if (!selectedModel) {
        toastActions.add(
          t(isEditing ? 'Enable Image Editing for an Image model in Model Provider settings.' : 'Please select a model')
        )
        return
      }

      if (selectedProvider === ModelProviderEnum.ChatboxAI && !settingsStore.getState().licenseKey) {
        toastActions.add(t('Please log in to Chatbox AI first'))
        return
      }

      try {
        const submission = beginSubmission()
        const input = editedRecord
          ? {
              referenceImages: submission.referenceImages,
              parentIds: [...new Set([...(editedRecord.parentIds ?? []), ...submission.parentIds])],
            }
          : getImageCreatorInput(latestRecord, submission.referenceImages, submission.parentIds)
        try {
          await createAndGenerate(
            {
              prompt: submittedPrompt.trim(),
              referenceImages: input.referenceImages,
              model: { provider: selectedProvider, modelId: selectedModel },
              imageGenerateNum: 1,
              aspectRatio: selectedRatio,
              parentIds: input.parentIds.length > 0 ? input.parentIds : undefined,
              conversationId: currentConversation?.id ?? uuid(),
            },
            {
              onRecordCreated: () => {
                submission.commit()
                followLatest.current = true
              },
            }
          )
        } catch (error) {
          await submission.rollback()
          throw error
        }
        if (submission.complete()) {
          setPrompt('')
          setEditedRecord(null)
        }
      } catch (error) {
        log.error('Failed to generate image:', error)
        toastActions.add(error instanceof Error ? error.message : String(error))
      }
    },
    [
      prompt,
      beginSubmission,
      latestRecord,
      editedRecord,
      currentConversation?.id,
      selectedProvider,
      selectedModel,
      selectedRatio,
      isCurrentlyGenerating,
      isRecordLoading,
      isEditing,
      t,
    ]
  )

  const handleQuickPromptSubmit = useCallback((quickPrompt: string) => handleSubmit(quickPrompt), [handleSubmit])
  const handleRegenerate = useCallback(
    async (record: ImageGeneration) => {
      if (isCurrentlyGenerating) return
      if (record.model.provider === ModelProviderEnum.ChatboxAI && !settingsStore.getState().licenseKey) {
        toastActions.add(t('Please log in to Chatbox AI first'))
        return
      }
      try {
        await createAndGenerate(
          {
            prompt: record.prompt,
            referenceImages: record.referenceImages,
            model: record.model,
            imageGenerateNum: record.imageGenerateNum,
            dalleStyle: record.dalleStyle,
            aspectRatio: record.aspectRatio,
            parentIds: record.parentIds,
            conversationId: currentConversation?.id ?? record.conversationId ?? record.id,
          },
          {
            onRecordCreated: () => {
              followLatest.current = true
            },
          }
        )
      } catch (error) {
        log.error('Failed to regenerate image:', error)
        toastActions.add(error instanceof Error ? error.message : String(error))
      }
    },
    [currentConversation?.id, isCurrentlyGenerating, t]
  )

  const handleReportGeneratedImage = useCallback(async (record: ImageGeneration) => {
    const contentId = [
      `Image generation prompt: ${record.prompt}`,
      `Record ID: ${record.id}`,
      record.taskId ? `Task ID: ${record.taskId}` : undefined,
      record.generatedImages.length > 0 ? `Images: ${record.generatedImages.join(', ')}` : undefined,
      `Model: ${record.model.provider}/${record.model.modelId}`,
    ]
      .filter((item): item is string => Boolean(item))
      .join('\n')

    await NiceModal.show('report-content', { contentId })
  }, [])

  const handleHistoryClick = useCallback(
    async (record: ImageGeneration) => {
      followLatest.current = true
      imageGenerationStore.getState().setCurrentRecordId(record.id)
      setPrompt('')
      setEditedRecord(null)

      await replaceReferenceImages([])
    },
    [replaceReferenceImages]
  )

  const handleEditPrompt = useCallback(
    async (record: ImageGeneration) => {
      textareaRef.current?.focus()
      setEditedRecord(record)
      await restoreRecordDraft(record, { setPrompt, replaceReferenceImages })
    },
    [replaceReferenceImages]
  )

  const handleNewCreation = useCallback(() => {
    void clearReferenceImages()
    imageGenerationStore.getState().setCurrentRecordId(null)
    setPrompt('')
    setEditedRecord(null)
    textareaRef.current?.focus()
  }, [clearReferenceImages])

  const handleLoadMoreHistory = useCallback(() => {
    setHistoryLimit((limit) => limit + 20)
  }, [])

  const handleDelete = useCallback(
    async (id: string) => {
      try {
        const conversation = conversations.find((item) => item.records.some((record) => record.id === id))
        if (!conversation) return
        for (const record of [...conversation.records].reverse()) await deleteRecord(record.id)
      } catch (error) {
        log.error('Failed to delete image conversation:', error)
        toastActions.add(error instanceof Error ? error.message : String(error))
      }
    },
    [conversations]
  )

  const getImageModelDisplayName = useCallback(
    (model: ImageGenerationModel) => resolveImageModelDisplayName(model, { imageModelGroups, providers }),
    [imageModelGroups, providers]
  )

  const modelDisplayName = useMemo(() => {
    if (!selectedModel) return t('No models available')
    return getImageModelDisplayName({
      provider: selectedProvider,
      modelId: selectedModel,
    })
  }, [selectedProvider, selectedModel, getImageModelDisplayName, t])

  const getHistoryImageModelDisplayName = useCallback(
    (model: ImageGenerationModel) => resolveHistoryImageModelDisplayName(model, { imageModelGroups, providers }),
    [imageModelGroups, providers]
  )

  const headerRight = isSmallScreen ? (
    <Flex align="center" className="controls">
      <IconButton
        icon={IconHistory}
        size="lg"
        iconSize={ICON_SIZE.touch}
        aria-label={t('History')}
        onClick={() => setShowMobileHistory(true)}
      />
      <IconButton
        icon={IconPlus}
        size="lg"
        iconSize={ICON_SIZE.touch}
        aria-label={t('New Creation')}
        onClick={handleNewCreation}
      />
    </Flex>
  ) : (
    <Flex align="center" gap="xxs" className="controls">
      <Button
        variant="subtle"
        color="chatbox-secondary"
        size="xs"
        fw={400}
        leftSection={<ScalableIcon icon={IconPlus} size={ICON_SIZE.inline} strokeWidth={ICON_STROKE_WIDTH} />}
        onClick={handleNewCreation}
        aria-label={t('New Creation')}
      >
        {t('New')}
      </Button>
      <Tooltip>
        <TooltipTrigger asChild>
          <IconButton
            icon={IconLayoutSidebarRight}
            aria-label={t('History')}
            aria-pressed={showHistory}
            variant={showHistory ? 'light' : 'subtle'}
            onClick={() => setShowHistory(!showHistory)}
          />
        </TooltipTrigger>
        <TooltipContent>{t('History')}</TooltipContent>
      </Tooltip>
    </Flex>
  )

  return (
    <Page title={t('Image Creator')} right={headerRight}>
      <Flex flex={1} h="100%" className="overflow-hidden relative">
        {/* Main Content Area */}
        <Flex direction="column" flex={1} h="100%" className="overflow-hidden relative">
          {/* Results Area */}
          <ScrollArea
            flex={1}
            type="auto"
            offsetScrollbars={!isSmallScreen}
            viewportRef={viewportRef}
            onScrollPositionChange={({ y }) => {
              const viewport = viewportRef.current
              if (viewport) followLatest.current = viewport.scrollHeight - viewport.clientHeight - y < 100
            }}
          >
            <Box ref={timelineRef} maw={900} mx="auto" py="xl" px="md" className="min-h-full">
              {historyError && (
                <ErrorNotice icon="error">
                  <Text size="sm">{historyError.message}</Text>
                  <Button variant="default" size="sm" onClick={() => void reloadHistory()}>
                    {t('Retry')}
                  </Button>
                </ErrorNotice>
              )}
              {!currentRecordId && <EmptyState onPromptSelect={handleQuickPromptSubmit} />}
              {currentRecordId && !currentConversation && <Loader size="sm" />}
              {currentConversation && (
                <ConversationTimeline
                  records={currentConversation.records}
                  generating={isCurrentlyGenerating}
                  getModelDisplayName={(record) => getImageModelDisplayName(record.model)}
                  onUseAsReference={handleUseAsReference}
                  onReport={(record) => void handleReportGeneratedImage(record)}
                  onResume={(id) => void resumeImageGenerationWithFollowUp(id)}
                  onRetry={(id) => void retryGeneration(id)}
                  onEditPrompt={(record) => void handleEditPrompt(record)}
                  onRegenerate={(record) => void handleRegenerate(record)}
                  gameEnabled={gameEnabled}
                  startedRecordId={startedRecordId}
                  onLeaveGame={() => textareaRef.current?.focus()}
                />
              )}
            </Box>
          </ScrollArea>

          {/* Input Area */}
          <Box py="md" px="sm">
            <Stack gap="sm" maw={800} mx="auto">
              {!currentRecord && welcomeCardMode !== 'none' && (
                <ChatboxWelcomeCard mode={welcomeCardMode} pageName={JK_PAGE_NAMES.IMAGE_PAGE} />
              )}

              <ReferenceImagesPreview
                images={referenceImages}
                onRemove={handleRemoveReferenceImage}
                onAddClick={() => fileInputRef.current?.click()}
              />

              <input
                ref={fileInputRef}
                data-testid={TestId.imageCreator.referenceInput}
                type="file"
                accept="image/*"
                multiple
                style={{ display: 'none' }}
                onChange={(e) => handleImageUpload(e.target.files)}
              />

              <Box className={INPUT_SURFACE_CLASS_NAME} style={INPUT_SURFACE_STYLE}>
                <Stack gap="xs">
                  <Textarea
                    ref={textareaRef}
                    placeholder={
                      t(
                        isEditing
                          ? 'Describe how you want to edit the image...'
                          : 'Describe the image you want to create...'
                      ) || ''
                    }
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    onPaste={(e) => {
                      const items = Array.from(e.clipboardData.items)
                      const images = items
                        .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
                        .map((item) => item.getAsFile())
                        .filter((file): file is File => file !== null)
                      if (images.length === 0) return

                      if (!items.some((item) => item.kind === 'string' && item.type === 'text/plain')) {
                        e.preventDefault()
                      }
                      handleImageUpload(images)
                    }}
                    minRows={2}
                    maxRows={6}
                    autosize
                    size="sm"
                    className="flex-1"
                    styles={{
                      root: { flex: 1 },
                      wrapper: { flex: 1 },
                      input: {
                        border: 'none',
                        backgroundColor: 'transparent',
                        paddingLeft: 8,
                        paddingRight: 8,
                        '&:focus': { border: 'none', boxShadow: 'none' },
                      },
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        void handleSubmit()
                      }
                    }}
                  />

                  {/* Toolbar Row */}
                  {isEditing && !selectedModel && (
                    <Text size="xs" c="dimmed">
                      {t('Enable Image Editing for an Image model in Model Provider settings.')}
                    </Text>
                  )}
                  <InputToolbar
                    isSmallScreen={isSmallScreen}
                    modelGroups={imageModelGroups}
                    modelSections={modelSections}
                    modelDisplayName={modelDisplayName}
                    selectedRatio={selectedRatio}
                    ratioOptions={ratioOptions}
                    onModelDrawerOpen={() => setShowModelDrawer(true)}
                    onRatioDrawerOpen={() => setShowRatioDrawer(true)}
                    onRatioSelect={setSelectedRatio}
                    onModelSelect={handleModelSelect}
                    onAddReference={() => fileInputRef.current?.click()}
                    trailing={
                      <ActionIcon
                        data-testid={TestId.imageCreator.submit}
                        size={32}
                        variant="filled"
                        color={isCurrentlyGenerating ? 'dark' : 'chatbox-brand'}
                        radius="xl"
                        onClick={isCurrentlyGenerating ? cancelGeneration : () => void handleSubmit()}
                        aria-label={t(isCurrentlyGenerating ? 'Stop' : isEditing ? 'Edit Image' : 'Create Image')}
                        disabled={(!prompt.trim() || !selectedModel || isRecordLoading) && !isCurrentlyGenerating}
                        className={`shrink-0 ${(!prompt.trim() || !selectedModel) && !isCurrentlyGenerating ? SEND_BUTTON_BLOCKED_CLASS : ''}`}
                        style={{ cursor: isCurrentlyGenerating ? 'pointer' : undefined }}
                      >
                        {isCurrentlyGenerating ? <Loader size={16} color="white" /> : <IconArrowUp size={16} />}
                      </ActionIcon>
                    }
                  />
                </Stack>
              </Box>

              <Text className="disclaimer-safe-area" size="xs" c="dimmed" ta="center">
                {t('AI-generated images may not be accurate. Review output carefully.')}
              </Text>
            </Stack>
          </Box>
        </Flex>

        {/* Desktop History Panel */}
        {!isSmallScreen && (
          <HistoryPanel
            show={showHistory}
            width={HISTORY_PANEL_WIDTH}
            historyCache={historyCache}
            historyLoading={historyLoading}
            currentRecordId={currentConversation?.latest.id ?? null}
            getModelDisplayName={(record) => getHistoryImageModelDisplayName(record.model)}
            hasNextPage={hasNextPage}
            isFetchingNextPage={isFetchingNextPage}
            onItemClick={handleHistoryClick}
            onLoadMore={handleLoadMoreHistory}
            onDelete={handleDelete}
          />
        )}

        {/* Mobile Drawers */}
        {isSmallScreen && (
          <>
            <MobileHistoryDrawer
              open={showMobileHistory}
              onOpenChange={setShowMobileHistory}
              historyCache={historyCache}
              historyLoading={historyLoading}
              currentRecordId={currentConversation?.latest.id ?? null}
              getModelDisplayName={(record) => getHistoryImageModelDisplayName(record.model)}
              hasNextPage={hasNextPage}
              isFetchingNextPage={isFetchingNextPage}
              onItemClick={handleHistoryClick}
              onLoadMore={handleLoadMoreHistory}
              onDelete={handleDelete}
            />

            <MobileModelDrawer
              open={showModelDrawer}
              onOpenChange={setShowModelDrawer}
              modelGroups={imageModelGroups}
              sections={modelSections}
              selectedProvider={selectedProvider}
              selectedModel={selectedModel}
              onSelect={handleModelSelect}
            />

            <MobileRatioDrawer
              open={showRatioDrawer}
              onOpenChange={setShowRatioDrawer}
              options={ratioOptions}
              selectedRatio={selectedRatio}
              onSelect={setSelectedRatio}
            />
          </>
        )}
      </Flex>
    </Page>
  )
}
