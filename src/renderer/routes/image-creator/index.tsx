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
import { useElementSize } from '@mantine/hooks'
import {
  getImageConversationHistoryRecord,
  groupImageGenerationConversations,
} from '@shared/image-generation-conversations'
import type { ImageGeneration, ImageGenerationModel } from '@shared/types'
import { ModelProviderEnum } from '@shared/types'
import {
  IconArrowUp,
  IconAspectRatio,
  IconChevronRight,
  IconHistory,
  IconPhoto,
  IconPlus,
  IconSparkles,
} from '@tabler/icons-react'
import { createFileRoute } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { v4 as uuid } from 'uuid'
import { JK_PAGE_NAMES } from '@/analytics/jk-events'
import { ChatboxWelcomeCard } from '@/components/common/ChatboxWelcomeCard'
import { ErrorNotice } from '@/components/common/ErrorNotice'
import { type ImageModelPurpose, ImageModelSelect, type ImageModelSelectSection } from '@/components/ImageModelSelect'
import { SEND_BUTTON_BLOCKED_CLASS } from '@/components/InputBox/inputSurface'
import Page from '@/components/layout/Page'
import { type ImageModelGroup, useImageModelGroups } from '@/hooks/useImageModelGroups'
import { useProviders } from '@/hooks/useProviders'
import { useIsSmallScreen } from '@/hooks/useScreenChange'
import useVersion from '@/hooks/useVersion'
import { getLogger } from '@/lib/utils'
import { resumeImageGenerationWithFollowUp } from '@/packages/chatbox-cli/image-task-follow-up'
import { useAuthInfoStore } from '@/stores/authInfoStore'
import { cancelGeneration, createAndGenerate, retryGeneration } from '@/stores/imageGenerationActions'
import {
  deleteRecord,
  imageGenerationStore,
  useCurrentGeneratingId,
  useCurrentRecordId,
  useImageGenerationConversationRecords,
  useImageGenerationRecord,
} from '@/stores/imageGenerationStore'
import { lastUsedModelStore, useLastUsedModelStore } from '@/stores/lastUsedModelStore'
import { settingsStore, useSettingsStore } from '@/stores/settingsStore'
import * as toastActions from '@/stores/toastActions'
import { getHomeWelcomeCardMode } from '@/utils/homeWelcomeCard'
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
  onNewCreation: () => void
}

const ACTION_LABELS_MIN_TOOLBAR_REM = 26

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
  onNewCreation,
}: InputToolbarProps) {
  const { t } = useTranslation()
  const { ref: toolbarRef, width: toolbarWidth } = useElementSize()
  const rootFontSize = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
  // Labelled upload and new-creation buttons only fit on one line when the toolbar is wide enough.
  const showActionLabels = toolbarWidth / rootFontSize >= ACTION_LABELS_MIN_TOOLBAR_REM

  return (
    <Flex ref={toolbarRef} align="center" gap={0} className="shrink-0 w-full" justify="space-between">
      {/* Left Group: Model, Ratio, Reference */}
      <Flex align="center" gap={0} className="min-w-0 overflow-hidden">
        {/* Model Select */}
        {isSmallScreen ? (
          <UnstyledButton
            onClick={onModelDrawerOpen}
            className="flex min-w-0 items-center gap-1 overflow-hidden px-2 py-1 rounded-lg hover:bg-[var(--chatbox-background-tertiary)] transition-colors"
          >
            <IconSparkles size={16} className="shrink-0 text-[var(--chatbox-tint-secondary)]" />
            <Text size="sm" className="min-w-0 text-[var(--chatbox-tint-secondary)] max-w-[120px] truncate">
              {modelDisplayName}
            </Text>
            <IconChevronRight size={14} className="shrink-0 text-[var(--chatbox-tint-tertiary)] rotate-90" />
          </UnstyledButton>
        ) : (
          <ImageModelSelect modelGroups={modelGroups} sections={modelSections} onSelect={onModelSelect}>
            <UnstyledButton className="flex min-w-0 items-center gap-1 overflow-hidden px-2 py-1 rounded-lg hover:bg-[var(--chatbox-background-tertiary)] transition-colors">
              <IconSparkles size={16} className="shrink-0 text-[var(--chatbox-tint-secondary)]" />
              <Text size="sm" className="min-w-0 text-[var(--chatbox-tint-secondary)] max-w-[120px] truncate">
                {modelDisplayName}
              </Text>
              <IconChevronRight size={14} className="shrink-0 text-[var(--chatbox-tint-tertiary)] rotate-90" />
            </UnstyledButton>
          </ImageModelSelect>
        )}

        {/* Ratio Select */}
        {isSmallScreen ? (
          <UnstyledButton
            onClick={onRatioDrawerOpen}
            className="flex shrink-0 items-center gap-1 px-2 py-1 rounded-lg hover:bg-[var(--chatbox-background-tertiary)] transition-colors"
          >
            <IconAspectRatio size={16} className="text-[var(--chatbox-tint-secondary)]" />
            <Text size="sm" className="text-[var(--chatbox-tint-secondary)]">
              {selectedRatio}
            </Text>
            <IconChevronRight size={14} className="text-[var(--chatbox-tint-tertiary)] rotate-90" />
          </UnstyledButton>
        ) : (
          <Menu position="top" withinPortal shadow="md" radius="lg">
            <Menu.Target>
              <UnstyledButton className="flex shrink-0 items-center gap-1 px-2 py-1 rounded-lg hover:bg-[var(--chatbox-background-tertiary)] transition-colors">
                <IconAspectRatio size={16} className="text-[var(--chatbox-tint-secondary)]" />
                <Text size="sm" className="text-[var(--chatbox-tint-secondary)]">
                  {selectedRatio}
                </Text>
                <IconChevronRight size={14} className="text-[var(--chatbox-tint-tertiary)] rotate-90" />
              </UnstyledButton>
            </Menu.Target>
            <Menu.Dropdown className="!rounded-lg" style={{ minWidth: 100 }}>
              {ratioOptions.map((ratio) => (
                <Menu.Item key={ratio} onClick={() => onRatioSelect(ratio)} className="!rounded-lg">
                  <Text size="sm" fw={500} ta="center">
                    {ratio}
                  </Text>
                </Menu.Item>
              ))}
            </Menu.Dropdown>
          </Menu>
        )}

        {/* Reference Image Button */}
        <UnstyledButton
          onClick={onAddReference}
          aria-label={t('Upload')}
          title={t('Upload') || ''}
          className="flex shrink-0 items-center gap-1 px-2 py-1 rounded-lg hover:bg-[var(--chatbox-background-tertiary)] transition-colors"
        >
          <IconPhoto size={16} className="text-[var(--chatbox-tint-secondary)]" />
          {showActionLabels && (
            <Text size="sm" className="whitespace-nowrap text-[var(--chatbox-tint-secondary)]">
              {t('Upload')}
            </Text>
          )}
        </UnstyledButton>
      </Flex>

      {/* Right Group: New Creation */}
      <Flex align="center" gap={4} className="shrink-0">
        {/* New Creation Button */}
        {isSmallScreen || !showActionLabels ? (
          <ActionIcon variant="light" size="md" radius="lg" onClick={onNewCreation} aria-label={t('New Creation')}>
            <IconPlus size={18} />
          </ActionIcon>
        ) : (
          <Button
            variant="light"
            size="compact-md"
            radius="lg"
            fz="sm"
            leftSection={<IconPlus size={16} />}
            onClick={onNewCreation}
          >
            {t('New Creation')}
          </Button>
        )}
      </Flex>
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
  const hasLicense = useSettingsStore((s) => Boolean(s.licenseKey))
  const hasExpiredLicense = useSettingsStore((s) => s.hasExpiredLicense)
  const isLoggedIn = useAuthInfoStore((s) => Boolean(s.accessToken && s.refreshToken))
  const { isExceeded, isExceededResolved } = useVersion()
  const welcomeCardMode = useMemo(
    () =>
      getHomeWelcomeCardMode({
        providerCount: providers.length,
        isLoggedIn,
        hasLicense,
        hasExpiredLicense,
        hideForStoreReview: isExceeded || !isExceededResolved,
      }),
    [providers.length, isLoggedIn, hasLicense, hasExpiredLicense, isExceeded, isExceededResolved]
  )

  const [prompt, setPrompt] = useState('')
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
  const [showHistory, setShowHistory] = useState(true)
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
    referenceImages.length > 0 || !!latestRecord?.generatedImages.length || !!latestRecord?.referenceImages.length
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

  const fileInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const timelineRef = useRef<HTMLDivElement>(null)
  const followLatest = useRef(true)

  useEffect(() => {
    followLatest.current = true
    if (currentConversation?.id) viewportRef.current?.scrollTo({ top: viewportRef.current.scrollHeight })
  }, [currentConversation?.id])

  useEffect(() => {
    const content = timelineRef.current
    if (!content) return
    const observer = new ResizeObserver(() => {
      const viewport = viewportRef.current
      if (viewport && followLatest.current) viewport.scrollTo({ top: viewport.scrollHeight })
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
        const input = getImageCreatorInput(latestRecord, submission.referenceImages, submission.parentIds)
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
        if (submission.complete()) setPrompt('')
      } catch (error) {
        log.error('Failed to generate image:', error)
        toastActions.add(error instanceof Error ? error.message : String(error))
      }
    },
    [
      prompt,
      beginSubmission,
      latestRecord,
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

      await replaceReferenceImages([])
    },
    [replaceReferenceImages]
  )

  const handleNewCreation = useCallback(() => {
    void clearReferenceImages()
    imageGenerationStore.getState().setCurrentRecordId(null)
    setPrompt('')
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
    <ActionIcon
      variant="subtle"
      color="gray"
      size="md"
      radius="lg"
      onClick={() => setShowMobileHistory(true)}
      className="controls"
    >
      <IconHistory size={20} />
    </ActionIcon>
  ) : (
    <UnstyledButton
      onClick={() => setShowHistory(!showHistory)}
      className={`controls flex items-center gap-1.5 px-3 py-1.5 rounded-lg ${showHistory ? 'bg-[var(--chatbox-background-tertiary)]' : 'bg-[var(--chatbox-background-secondary)]'}`}
    >
      <IconHistory size={18} className="text-[var(--chatbox-tint-secondary)]" />
      <Text size="sm" className="text-[var(--chatbox-tint-secondary)]">
        {t('History')}
      </Text>
    </UnstyledButton>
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
                type="file"
                accept="image/*"
                multiple
                style={{ display: 'none' }}
                onChange={(e) => handleImageUpload(e.target.files)}
              />

              <Box
                className="rounded-lg bg-[var(--chatbox-background-secondary)] px-3 py-2"
                style={{ border: '1px solid var(--chatbox-border-primary)' }}
              >
                <Stack gap="xs">
                  {/* Input Row */}
                  <Flex align="flex-end" gap={4}>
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
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault()
                          void handleSubmit()
                        }
                      }}
                    />

                    {/* Send / Stop Button */}
                    <ActionIcon
                      size={32}
                      variant="filled"
                      color={isCurrentlyGenerating ? 'dark' : 'chatbox-brand'}
                      radius="xl"
                      onClick={isCurrentlyGenerating ? cancelGeneration : () => void handleSubmit()}
                      aria-label={t(isCurrentlyGenerating ? 'Stop' : isEditing ? 'Edit Image' : 'Create Image')}
                      title={t(isEditing ? 'Edit Image' : 'Create Image')}
                      disabled={(!prompt.trim() || !selectedModel || isRecordLoading) && !isCurrentlyGenerating}
                      className={`shrink-0 mb-1 ${(!prompt.trim() || !selectedModel) && !isCurrentlyGenerating ? SEND_BUTTON_BLOCKED_CLASS : ''}`}
                      style={{ cursor: isCurrentlyGenerating ? 'pointer' : undefined }}
                    >
                      {isCurrentlyGenerating ? <Loader size={16} color="white" /> : <IconArrowUp size={16} />}
                    </ActionIcon>
                  </Flex>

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
                    onNewCreation={handleNewCreation}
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
            onNewCreation={handleNewCreation}
            onClose={() => setShowHistory(false)}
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
              onNewCreation={handleNewCreation}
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
