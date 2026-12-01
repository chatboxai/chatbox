import { canResumeImageGeneration } from '@chatbox/core/application/image-generation'
import NiceModal from '@ebay/nice-modal-react'
import { TestId } from '@shared/automation/testids'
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
  Transition,
  UnstyledButton,
} from '@mantine/core'
import { useElementSize } from '@mantine/hooks'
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
import { JK_PAGE_NAMES } from '@/analytics/jk-events'
import { ChatboxWelcomeCard } from '@/components/common/ChatboxWelcomeCard'
import errorNoticeClasses from '@/components/common/ErrorNotice.module.css'
import { ICON_SIZE, ICON_STROKE_WIDTH, IconButton } from '@/components/common/IconButton'
import { ScalableIcon } from '@/components/common/ScalableIcon'
import { ImageModelSelect } from '@/components/ImageModelSelect'
import {
  INPUT_SURFACE_CLASS_NAME,
  INPUT_SURFACE_STYLE,
  SEND_BUTTON_BLOCKED_CLASS,
} from '@/components/InputBox/inputSurface'
import Page from '@/components/layout/Page'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { type ImageModelGroup, useImageModelGroups } from '@/hooks/useImageModelGroups'
import { useProviders } from '@/hooks/useProviders'
import { useIsSmallScreen } from '@/hooks/useScreenChange'
import useVersion from '@/hooks/useVersion'
import { getLogger } from '@/lib/utils'
import { resumeImageGenerationWithFollowUp } from '@/packages/chatbox-cli/image-task-follow-up'
import imageFailurePlaceholder from '@/static/images/errors/img-fail-placeholder.png'
import { useAuthInfoStore } from '@/stores/authInfoStore'
import { cancelGeneration, createAndGenerate, retryGeneration } from '@/stores/imageGenerationActions'
import {
  deleteRecord,
  IMAGE_GEN_LIST_QUERY_KEY,
  imageGenerationStore,
  useCurrentGeneratingId,
  useCurrentRecordId,
  useImageGenerationHistory,
  useImageGenerationRecord,
} from '@/stores/imageGenerationStore'
import { lastUsedModelStore, useLastUsedModelStore } from '@/stores/lastUsedModelStore'
import { queryClient } from '@/stores/queryClient'
import { settingsStore, useSettingsStore } from '@/stores/settingsStore'
import * as toastActions from '@/stores/toastActions'
import { getHomeWelcomeCardMode } from '@/utils/homeWelcomeCard'
import { HISTORY_PANEL_WIDTH } from './-components/constants'
import { DinoDash } from './-components/DinoDash'
import { EmptyState } from './-components/EmptyState'
import { GeneratedImagesGallery } from './-components/GeneratedImagesGallery'
import { HistoryPanel } from './-components/HistoryPanel'
import { ImageGenerationErrorTips } from './-components/ImageGenerationErrorTips'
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
import { PromptDisplay } from './-components/PromptDisplay'
import { ReferenceImagesPreview } from './-components/ReferenceImagesPreview'
import { LoadingShimmer } from './-components/Shimmer'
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
  modelDisplayName: string
  selectedRatio: string
  ratioOptions: string[]
  onModelDrawerOpen: () => void
  onRatioDrawerOpen: () => void
  onRatioSelect: (ratio: string) => void
  onModelSelect: (provider: string, model: string) => void
  onAddReference: () => void
  /** The send button, at the end of the row as in the chat composer. */
  trailing: ReactNode
}

const ACTION_LABELS_MIN_TOOLBAR_REM = 26

function InputToolbar({
  isSmallScreen,
  modelGroups,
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
          <ImageModelSelect modelGroups={modelGroups} onSelect={onModelSelect}>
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
      </UnstyledButton>

      <div className="ml-auto flex-none">{trailing}</div>
    </Flex>
  )
}

/* ============================================
   Main Page Component
   ============================================ */

function ImageCreatorPage() {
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
  const [showHistory, setShowHistory] = useState(false)
  const [showMobileHistory, setShowMobileHistory] = useState(false)
  const selection = resolveImageModelSelection(
    imageModelGroups,
    picture?.provider ?? ModelProviderEnum.ChatboxAI,
    picture?.modelId ?? ''
  )
  const selectedProvider = selection?.provider ?? ''
  const selectedModel = selection?.model ?? ''
  const [selectedRatio, setSelectedRatio] = useState<string>('auto')
  const [showModelDrawer, setShowModelDrawer] = useState(false)
  const [showRatioDrawer, setShowRatioDrawer] = useState(false)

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

  const currentGeneratingId = useCurrentGeneratingId()
  const currentRecordId = useCurrentRecordId()
  const { data: currentRecord } = useImageGenerationRecord(currentRecordId)

  const {
    data: historyData,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isLoading: historyLoading,
  } = useImageGenerationHistory()

  const historyCache = useMemo(() => {
    return historyData?.pages.flatMap((page) => page.items) ?? []
  }, [historyData])

  const hadHistory = useRef(false)
  useEffect(() => {
    if (historyCache.length > 0 && !hadHistory.current) setShowHistory(true)
    hadHistory.current = historyCache.length > 0
  }, [historyCache.length])

  const isCurrentlyGenerating = currentGeneratingId !== null
  const isWaitingForImages = currentRecord?.status === 'generating' && currentRecord.generatedImages.length === 0
  const gameEnabled = useSettingsStore((s) => s.enableImageGenerationGame)
  // A run left 'generating' by an earlier session has nothing behind it and keeps the shimmer. A record whose run
  // started here keeps its game until its images arrive, which can be a moment after the run reports it is done.
  const [startedRecordId, setStartedRecordId] = useState<string | null>(null)
  if (currentGeneratingId && currentGeneratingId !== startedRecordId) setStartedRecordId(currentGeneratingId)
  const showWaitingGame = gameEnabled && isWaitingForImages && currentRecord?.id === startedRecordId

  const fileInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    setSelectedRatio((prev) => resolveImageRatioSelection(prev, ratioOptions))
  }, [ratioOptions])

  const handleModelSelect = useCallback(
    (provider: string, model: string) => {
      lastUsedModelStore.getState().setPictureModel(provider, model)

      const capabilities = imageModelGroups
        .find((group) => group.providerId === provider)
        ?.models.find((option) => option.modelId === model)?.capabilities
      const newRatioOptions = getImageModelRatioOptions(model, capabilities)
      setSelectedRatio((prev) => resolveImageRatioSelection(prev, newRatioOptions))
    },
    [imageModelGroups]
  )

  /** Checks shared by every way of starting a generation; shows why when it cannot start. */
  const canGenerate = useCallback(
    (provider: string, modelId: string | undefined) => {
      if (!modelId) {
        toastActions.add(t('Please select a model'))
        return false
      }
      if (provider === ModelProviderEnum.ChatboxAI && !settingsStore.getState().licenseKey) {
        toastActions.add(t('Please log in to Chatbox AI first'))
        return false
      }
      return true
    },
    [t]
  )

  const handleSubmit = useCallback(async () => {
    if (!prompt.trim() || isCurrentlyGenerating) return
    if (!canGenerate(selectedProvider, selectedModel)) return

    try {
      const submission = beginSubmission()
      try {
        await createAndGenerate(
          {
            prompt: prompt.trim(),
            referenceImages: submission.referenceImages,
            model: { provider: selectedProvider, modelId: selectedModel },
            imageGenerateNum: 1,
            aspectRatio: selectedRatio,
            parentIds: submission.parentIds.length > 0 ? submission.parentIds : undefined,
          },
          { onRecordCreated: submission.commit }
        )
      } catch (error) {
        await submission.rollback()
        throw error
      }
      if (submission.complete()) textareaRef.current?.select()
    } catch (error) {
      log.error('Failed to generate image:', error)
    }
  }, [prompt, beginSubmission, selectedProvider, selectedModel, selectedRatio, isCurrentlyGenerating, canGenerate])

  /** Runs the record's request again as a new record, with its original model, ratio and references. */
  const handleRegenerate = useCallback(
    async (record: ImageGeneration) => {
      if (isCurrentlyGenerating) return
      if (!canGenerate(record.model.provider, record.model.modelId)) return
      try {
        await createAndGenerate({
          prompt: record.prompt,
          referenceImages: record.referenceImages,
          model: record.model,
          imageGenerateNum: record.imageGenerateNum,
          aspectRatio: record.aspectRatio,
        })
      } catch (error) {
        log.error('Failed to regenerate image:', error)
      }
    },
    [isCurrentlyGenerating, canGenerate]
  )

  const handleQuickPromptSubmit = useCallback((quickPrompt: string) => {
    setPrompt(quickPrompt)
    textareaRef.current?.focus()
  }, [])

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
      imageGenerationStore.getState().setCurrentRecordId(record.id)
      await restoreRecordDraft(record, { setPrompt, replaceReferenceImages })
    },
    [replaceReferenceImages]
  )

  const handleEditPrompt = useCallback(
    async (record: ImageGeneration) => {
      textareaRef.current?.focus()
      await restoreRecordDraft(record, { setPrompt, replaceReferenceImages })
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
    if (hasNextPage && !isFetchingNextPage) {
      void fetchNextPage()
    }
  }, [hasNextPage, isFetchingNextPage, fetchNextPage])

  const handleDelete = useCallback(async (id: string) => {
    try {
      await deleteRecord(id)
      queryClient.invalidateQueries({ queryKey: [IMAGE_GEN_LIST_QUERY_KEY] })
    } catch (error) {
      log.error('Failed to delete record:', error)
    }
  }, [])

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
        aria-label={t('New')}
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
          <ScrollArea flex={1} type="auto" offsetScrollbars={!isSmallScreen}>
            <Box maw={800} mx="auto" py="xl" px="md" className="min-h-full">
              {!currentRecord && <EmptyState onPromptSelect={handleQuickPromptSubmit} />}

              {currentRecord && (
                <Stack gap="lg" className="animate-in fade-in duration-300">
                  {currentRecord.status === 'error' && currentRecord.generatedImages.length === 0 && (
                    <div className={errorNoticeClasses.placeholder}>
                      <img src={imageFailurePlaceholder} alt="" />
                    </div>
                  )}

                  {currentRecord.status === 'error' && (
                    <ImageGenerationErrorTips
                      record={currentRecord}
                      onRetry={() => void retryGeneration(currentRecord.id)}
                      onEdit={() => void handleEditPrompt(currentRecord)}
                      onResume={
                        canResumeImageGeneration(currentRecord)
                          ? () => void resumeImageGenerationWithFollowUp(currentRecord.id)
                          : undefined
                      }
                      isRetrying={isCurrentlyGenerating}
                    />
                  )}

                  {/* The images and the waiting game share one cell, so finished images show under the fading game. */}
                  <div className="grid empty:hidden [&>*]:self-start [&>*]:[grid-area:1/1]">
                    {currentRecord.generatedImages.length > 0 && (
                      <Flex justify="center" w="100%">
                        <GeneratedImagesGallery
                          images={currentRecord.generatedImages}
                          thumbnails={currentRecord.generatedImageThumbnails}
                          onUseAsReference={(urlOrKey) => handleUseAsReference(urlOrKey, currentRecord.id)}
                          onReport={() => void handleReportGeneratedImage(currentRecord)}
                        />
                      </Flex>
                    )}
                    {gameEnabled && (
                      <Transition key={currentRecord.id} mounted={showWaitingGame} transition="fade" duration={300}>
                        {(styles) => (
                          <DinoDash
                            style={styles}
                            waiting={showWaitingGame}
                            // Focus moves on to the prompt, so the next Space types instead of scrolling the page.
                            onLeaveWithFocus={() => textareaRef.current?.focus()}
                          />
                        )}
                      </Transition>
                    )}
                    {isWaitingForImages && !showWaitingGame && <LoadingShimmer />}
                  </div>

                  <PromptDisplay
                    prompt={currentRecord.prompt}
                    modelDisplayName={getImageModelDisplayName(currentRecord.model)}
                    referenceImageCount={currentRecord.referenceImages.length}
                    aspectRatio={currentRecord.aspectRatio}
                    onRegenerate={
                      currentRecord.status === 'done' ? () => void handleRegenerate(currentRecord) : undefined
                    }
                    disabled={isCurrentlyGenerating}
                  />

                  {(currentRecord.status === 'pending' || currentRecord.status === 'generating') &&
                    currentRecord.taskId &&
                    !isCurrentlyGenerating && (
                      <Flex justify="center" w="100%">
                        <Button
                          variant="light"
                          onClick={() => void resumeImageGenerationWithFollowUp(currentRecord.id)}
                        >
                          {t('Resume Generation')}
                        </Button>
                      </Flex>
                    )}
                </Stack>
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
                    placeholder={t('Describe the image you want to create...') || ''}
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
                  <InputToolbar
                    isSmallScreen={isSmallScreen}
                    modelGroups={imageModelGroups}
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
                        onClick={isCurrentlyGenerating ? cancelGeneration : handleSubmit}
                        disabled={(!prompt.trim() || !selectedModel) && !isCurrentlyGenerating}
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
            currentRecordId={currentRecord?.id ?? null}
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
              currentRecordId={currentRecord?.id ?? null}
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
