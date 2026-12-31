import { MAX_CHAT_IMAGE_ATTACHMENTS } from '@chatbox/core/application/attachments'
import { getSubmitAvailability } from '@chatbox/core/session/action-gates'
import { isActionAvailableInMode, resolveSessionMode } from '@chatbox/core/session/mode-policy'
import NiceModal from '@ebay/nice-modal-react'
import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom'
import { ActionIcon, Box, Button, Flex, Loader, Menu, Stack, Text, UnstyledButton } from '@mantine/core'
import { useViewportSize } from '@mantine/hooks'
import { TestId } from '@shared/automation/testids'
import { type ComposerEnterAction, resolveComposerEnterAction } from '@shared/composer-enter-action'
import {
  getFileAcceptConfig,
  getFileAcceptString,
  getUnsupportedFileType,
  isSupportedFile,
} from '@shared/file-extensions'
import { KNOWLEDGE_BASE_MAX_FILE_SIZE, KNOWLEDGE_BASE_MAX_FILE_SIZE_LABEL } from '@shared/knowledge-base'
import { supportsModelToolUse } from '@shared/models/capabilities'
import { formatNumber } from '@shared/utils'
import { resolveReasoningProviderOptions } from '@shared/utils/reasoning-control'
import {
  IconAdjustmentsHorizontal,
  IconAlertCircle,
  IconArrowBackUp,
  IconArrowUp,
  IconChevronRight,
  IconCirclePlus,
  IconFileMusic,
  IconFilePencil,
  IconFolder,
  IconPhoto,
  IconPlayerStopFilled,
  IconWand,
} from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useAtom } from 'jotai'
import { pick } from 'lodash'
import type React from 'react'
import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { useDropzone } from 'react-dropzone'
import { useTranslation } from 'react-i18next'
import { v4 as uuidv4 } from 'uuid'
import { useStore } from 'zustand'
import { JK_PAGE_NAMES } from '@/analytics/jk-events'
import { rendererApplication } from '@/app/renderer-application'
import { ErrorBoundary } from '@/components/common/ErrorBoundary'
import { paddedContentColumnClassName } from '@/components/layout/contentColumn'
import { AppTooltip as Tooltip } from '@/components/ui/tooltip'
import useInputBoxHistory from '@/hooks/useInputBoxHistory'
import { useKnowledgeBase } from '@/hooks/useKnowledgeBase'
import { messageDraftStorageKey, updateMessageDraft } from '@/hooks/useMessageInput'
import { useProviders } from '@/hooks/useProviders'
import { useSaveBlob } from '@/hooks/useSaveBlob'
import { useIsSmallScreen } from '@/hooks/useScreenChange'
import { useSessionControls } from '@/hooks/useSessionLockState'
import { useSessionPresentation } from '@/hooks/useSessionPresentation'
import { cn } from '@/lib/utils'
import { navigateToSettings } from '@/modals/settings-navigation'
import { isAutoCompactionEnabled, useContextTokens, useIsCompactionInProgress } from '@/packages/context-management'
import { trackingEvent } from '@/packages/event'
import {
  isLocalWorkAttachment,
  LOCAL_WORK_ATTACHMENT_ACCEPT,
  LOCAL_WORK_ATTACHMENT_MAX_BYTES,
} from '@/packages/mobile-work-mode/attachments'
import { getModelContextWindowSync, useModelRegistryVersion } from '@/packages/model-registry'
import * as picUtils from '@/packages/pic_utils'
import { skillsController, subscribeSkillsChanged } from '@/packages/skills/controller'
import { transcribeOpenAICompatibleAudio } from '@/packages/speech-to-text/openai-compatible'
import { seedExactDraftTokens } from '@/packages/token-estimation'
import { resolveTokenSandboxMode } from '@/packages/token-estimation/policy'
import { useVoiceInputOffered } from '@/packages/voice-input/useVoiceInputOffered'
import platform from '@/platform'
import { StorageKeyGenerator } from '@/storage/StoreStorage'
import * as atoms from '@/stores/atoms'
import { useSessionAgentMode } from '@/stores/session/agent-mode'
import { switchCurrentSession } from '@/stores/session/crud'
import { useSessionSettings } from '@/stores/session/session-settings'
import { resolveWebBrowsingMode } from '@/stores/session/web-browsing'
import { settingsStore, useSettingsStore } from '@/stores/settingsStore'
import { useUIStore } from '@/stores/uiStore'
import { confirmModelSwitchIfNeeded } from '@/utils/prompt-cache-confirm'
import { getSessionLockNotice, notifySessionLockBlocked } from '@/utils/session-lock-copy'
import { trackEvent } from '@/utils/track'
import type {
  KnowledgeBase,
  Message,
  ProviderModelInfo,
  SessionAttachment,
  SessionAttachmentIndexingStage,
  SessionSettings,
  SessionType,
} from '../../../shared/types'
import * as dom from '../../hooks/dom'
import {
  enqueueUserMessage,
  MAX_QUEUED_MESSAGES,
  messageQueueStore,
  requestSteerFirstQueuedMessage,
  requestSteerQueuedMessage,
  resumeQueueAndDrain,
} from '../../stores/session/message-queue'
import { startPreparedSessionAttachmentIndexing } from '../../stores/sessionAttachmentRagIndexing'
import * as sessionHelpers from '../../stores/sessionHelpers'
import * as toastActions from '../../stores/toastActions'
import type { PreprocessedFile } from '../../types/input-box'
import { CompactionStatus } from '../chat/CompactionStatus'
import { AdaptiveModal } from '../common/AdaptiveModal'
import { CompressionModal } from '../common/CompressionModal'
import { ScalableIcon } from '../common/ScalableIcon'
import Disclaimer from '../Disclaimer'
import { ModelProviderIcon } from '../icons/ModelProviderIcon'
import ModelSelectorV2 from '../ModelSelectorV2'
import type { ModelSelectorController } from '../ModelSelectorV2/types'
import AgentModeButton from './AgentModeButton'
import { FileMiniCard, getParserTypeLabel, ImageMiniCard } from './Attachments'
import { getAgentModeUIState } from './agentModeState'
import { ChatExportImportModal } from './ChatExportImportModal'
import { ComposerSettingsMenu } from './ComposerSettingsMenu'
import { type ChatExportPromptBatch, isChatExportCandidateFile, partitionChatExportFiles } from './chatExportAttachment'
import { ImageUploadInput } from './ImageUploadInput'
import {
  COMPOSER_NOTICE_CLASS_NAME,
  COMPOSER_NOTICE_STYLE,
  INPUT_SURFACE_CLASS_NAME,
  INPUT_SURFACE_MIN_HEIGHT_CLASS_NAME,
  INPUT_SURFACE_STYLE,
  SEND_BUTTON_BLOCKED_CLASS,
  SKILL_MENU_SURFACE_CLASS_NAME,
} from './inputSurface'
import { insertTranscript } from './insertTranscript'
import { MessageInputField, type MessageInputFieldRef } from './MessageInputField'
import { promptForMissingModel } from './missingModelPrompt'
import PendingActionBar from './PendingActionBar'
import { cleanupFile, markFileProcessing, onFileProcessed, storeFilePromise } from './preprocessState'
import { QueuedMessagesBar } from './QueuedMessagesBar'
import ReasoningControlButton from './ReasoningControlButton'
import { mergeSessionAttachmentStatesIntoFiles, shouldRefetchSessionAttachmentStates } from './sessionAttachmentState'
import { getTrailingSkillCommand, insertSkillCommandText } from './skillCommand'
import { getComposerPlaceholder, getSubmitAction, getSubmitControl, type SubmitOptions } from './submitAction'
import TokenCountMenu from './TokenCountMenu'
import { useModelToolCapabilities } from './useModelToolCapabilities'
import { useReasoningControlState } from './useReasoningControlState'
import { useThreadCreation } from './useThreadCreation'
import { useVoiceInput, VOICE_INPUT_PLATFORMS } from './useVoiceInput'
import { isMobileVoiceTakeover, MobileVoiceInputPanel, VoiceInputButton, VoiceInputPanel } from './VoiceInput'
import { WebSearchUnavailableBanner } from './WebSearchUnavailableBanner'
import WorkModeStatusRow from './WorkModeStatusRow'

export type InputBoxPayload = {
  constructedMessage: Message
  needGenerating?: boolean
  onUserMessageReady?: () => void
  settingsPatch?: Partial<SessionSettings>
}

export type InputBoxRef = {
  setQuote: (quote: string) => void
  getInput?: () => string
  setInput?: (text: string) => void
  submitInput?: (text: string, action: ComposerEnterAction) => void
}

export type InputBoxProps = {
  tokenEstimationEnabled?: boolean
  sessionId?: string
  sessionType?: SessionType
  /** Copilot picked on the new-chat page, where the draft session is not persisted yet. */
  draftCopilotId?: string
  draftCopilotName?: string
  model?: {
    provider: string
    modelId: string
  }
  fullWidth?: boolean
  compact?: boolean
  onDraftChange?(text: string): void
  onSelectModel?(provider: string, model: string): void
  onSubmit?(payload: InputBoxPayload): Promise<void>
  onStopGenerating?(): boolean
  stopGenerationStatus?: 'idle' | 'stopping' | 'failed'
  onStartNewThread?(): Promise<(() => Promise<boolean>) | undefined>
  onClickSessionSettings?(): boolean | Promise<boolean>
}

function getSessionAttachmentProgressValue(embeddedChunks?: number, totalChunks?: number): number | undefined {
  if (!totalChunks || totalChunks <= 0 || embeddedChunks === undefined) return undefined
  return Math.max(0, Math.min(100, Math.round((embeddedChunks / totalChunks) * 100)))
}

function getSessionAttachmentStageLabel(
  stage: SessionAttachmentIndexingStage | undefined,
  t: (key: string) => string
): string {
  switch (stage) {
    case 'queued':
      return t('Queued')
    case 'chunking':
      return t('Preparing')
    case 'embedding':
      return t('Indexing')
    case 'finalizing':
      return t('Finishing')
    case 'ready':
      return t('Indexed')
    default:
      return t('Indexing')
  }
}

const InputBox = forwardRef<InputBoxRef, InputBoxProps>(
  (
    {
      sessionId,
      sessionType = 'chat',
      tokenEstimationEnabled = true,
      draftCopilotId,
      draftCopilotName,
      model,
      fullWidth = false,
      compact = false,
      onDraftChange,
      onSelectModel,
      onSubmit,
      onStopGenerating,
      stopGenerationStatus = 'idle',
      onStartNewThread,
      onClickSessionSettings,
    },
    ref
  ) => {
    const modelRegistryVersion = useModelRegistryVersion()

    const { t } = useTranslation()
    const navigate = useNavigate()
    const isSmallScreen = useIsSmallScreen()
    const toolbarIconSize = isSmallScreen ? 22 : 18
    const { height: viewportHeight } = useViewportSize()
    const pasteLongTextAsAFile = useSettingsStore((state) => state.pasteLongTextAsAFile)
    const shortcuts = useSettingsStore((state) => state.shortcuts)
    const widthFull = useUIStore((s) => s.widthFull) || fullWidth
    const saveBlob = useSaveBlob()

    const currentSessionId = sessionId
    const isNewSession = currentSessionId === 'new'

    // Session-level web browsing mode
    const sessionWebBrowsingMap = useUIStore((s) => s.sessionWebBrowsingMap)
    const newSessionWebBrowsingDefault = useUIStore((s) => s.newSessionWebBrowsingDefault)
    const setSessionWebBrowsing = useUIStore((s) => s.setSessionWebBrowsing)
    const updateCurrentWebBrowsingDisplay = useUIStore((s) => s.updateCurrentWebBrowsingDisplay)
    // Existing sessions keep their own value. New chats additionally inherit
    // the user's last explicit choice before falling back to provider defaults.
    const webBrowsingMode = useMemo(() => {
      return resolveWebBrowsingMode(
        currentSessionId || 'new',
        model?.provider,
        sessionWebBrowsingMap,
        newSessionWebBrowsingDefault
      )
    }, [currentSessionId, model?.provider, newSessionWebBrowsingDefault, sessionWebBrowsingMap])

    // this is used for keyboard shortcut. if we don't provide this, kbd wont know what to set when it's a new session(it doesnt have provider info)
    useEffect(() => {
      updateCurrentWebBrowsingDisplay(currentSessionId || 'new', webBrowsingMode)
    }, [currentSessionId, webBrowsingMode, updateCurrentWebBrowsingDisplay])

    const setWebBrowsingMode = useCallback(
      (enabled: boolean) => {
        setSessionWebBrowsing(currentSessionId || 'new', enabled)
      },
      [currentSessionId, setSessionWebBrowsing]
    )

    // messageInput lives inside the MessageInputField child component to avoid
    // re-rendering the entire InputBox (20+ hooks, 1300+ lines) on every keystroke.
    // The parent only keeps a ref to the latest text and a boolean for empty/non-empty.
    const messageInputFieldRef = useRef<MessageInputFieldRef>(null)
    const latestInputRef = useRef('')
    const [hasTextContent, setHasTextContent] = useState(false)
    const draftMessageIdRef = useRef<string | undefined>(undefined)
    const enabledSkillNames = useSettingsStore((state) => state.skills.enabledSkillNames)
    const speechToText = useSettingsStore((state) => state.extension.speechToText)
    const [inputSkills, setInputSkills] = useState<Array<{ name: string; description: string }>>([])
    const [inputSkillsLoading, setInputSkillsLoading] = useState(false)
    const [skillCommandQuery, setSkillCommandQuery] = useState<string | null>(null)
    const [skillCommandSelectedIndex, setSkillCommandSelectedIndex] = useState(0)
    const skillCommandQueryRef = useRef<string | null>(null)
    const skillMenuAnchorRef = useRef<HTMLDivElement | null>(null)
    const skillMenuFloatingRef = useRef<HTMLDivElement | null>(null)

    const [pendingDraftSubmit, setPendingDraftSubmit] = useState<{
      text: string
      needGenerating: boolean
      options: SubmitOptions
    }>()
    const voiceSubmitArgsRef = useRef<[boolean, SubmitOptions]>([true, {}])
    const draftKey = messageDraftStorageKey(sessionId, isNewSession)
    const voice = useVoiceInput(
      useCallback(
        (text: string, send: boolean, replaces?: string) => {
          const next = insertTranscript(messageInputFieldRef.current, draftKey, text, replaces)
          if (next === undefined) return
          latestInputRef.current = next
          if (send) {
            const [needGenerating, options] = voiceSubmitArgsRef.current
            voiceSubmitArgsRef.current = [true, {}]
            setPendingDraftSubmit({ text: next, needGenerating, options })
            return
          }
          setTimeout(() => {
            dom.focusMessageInput()
            dom.setMessageInputCursorToEnd()
          }, 0)
        },
        [draftKey]
      ),
      model
    )
    const voiceOffered = useVoiceInputOffered()
    const voiceDictating = voice.phase === 'recording' || voice.phase === 'transcribing' || voice.phase === 'correcting'
    // The rest of the composer stays mounted, so the draft and attachments survive the takeover.
    const voiceTakeover = platform.type === 'mobile' && isMobileVoiceTakeover(voice)

    const debouncedUpdateTimerRef = useRef<ReturnType<typeof setTimeout>>()
    const resetHistoryIndexRef = useRef<() => void>(() => {})

    // Called only on real user typing (not programmatic setValue), to avoid resetting history navigation
    const onUserInput = useCallback(() => {
      resetHistoryIndexRef.current()
    }, [])

    const updateSkillCommandQuery = useCallback((query: string | null) => {
      if (skillCommandQueryRef.current === query) return
      skillCommandQueryRef.current = query
      setSkillCommandQuery(query)
      setSkillCommandSelectedIndex(0)
    }, [])

    const onDraftChangeRef = useRef(onDraftChange)
    onDraftChangeRef.current = onDraftChange

    const onMessageInputValueChange = useCallback(
      (value: string) => {
        latestInputRef.current = value
        onDraftChangeRef.current?.(value)
        const hasContent = value.trim().length > 0
        setHasTextContent((prev) => {
          if (prev === hasContent) return prev
          return hasContent
        })
        const trigger = getTrailingSkillCommand(value)
        const nextSkillCommandQuery = trigger?.query ?? null
        updateSkillCommandQuery(nextSkillCommandQuery)
        // Schedule debounced pre-constructed message update
        clearTimeout(debouncedUpdateTimerRef.current)
        debouncedUpdateTimerRef.current = setTimeout(() => flushRef.current(), 300)
      },
      [updateSkillCommandQuery]
    )

    const loadInputSkills = useCallback(async () => {
      setInputSkillsLoading(true)
      try {
        const allSkills = await skillsController.discoverSkills()
        setInputSkills(allSkills.map((skill) => ({ name: skill.name, description: skill.description })))
      } catch {
        setInputSkills([])
      } finally {
        setInputSkillsLoading(false)
      }
    }, [])

    useEffect(() => {
      if (skillCommandQuery === null || inputSkills.length > 0 || inputSkillsLoading) {
        return
      }
      void loadInputSkills()
    }, [inputSkills.length, inputSkillsLoading, loadInputSkills, skillCommandQuery])

    useEffect(() => {
      return subscribeSkillsChanged(() => {
        setInputSkills([])
      })
    }, [])

    const enabledInputSkills = useMemo(
      () => inputSkills.filter((skill) => enabledSkillNames.includes(skill.name)),
      [enabledSkillNames, inputSkills]
    )
    const matchingInputSkills = useMemo(() => {
      if (skillCommandQuery === null) return []
      const query = skillCommandQuery.trim().toLowerCase()
      const matchingSkills = query
        ? enabledInputSkills.filter(
            (skill) => skill.name.toLowerCase().includes(query) || skill.description.toLowerCase().includes(query)
          )
        : enabledInputSkills
      return matchingSkills.slice(0, 8)
    }, [enabledInputSkills, skillCommandQuery])

    useEffect(() => {
      setSkillCommandSelectedIndex((index) => Math.min(index, Math.max(0, matchingInputSkills.length - 1)))
    }, [matchingInputSkills.length])

    const insertSkillCommand = useCallback(
      (skillName: string) => {
        messageInputFieldRef.current?.setValue((prev) => insertSkillCommandText(prev, skillName))
        updateSkillCommandQuery(null)
        setTimeout(() => {
          dom.focusMessageInput()
          dom.setMessageInputCursorToEnd()
        }, 0)
      },
      [updateSkillCommandQuery]
    )

    // Pre-constructed message state (scoped by session)
    const [preConstructedMessage, setPreConstructedMessage] = useAtom(
      atoms.inputBoxPreConstructedMessageFamily(currentSessionId || 'new')
    )
    const preConstructedMessageRef = useRef(preConstructedMessage)
    preConstructedMessageRef.current = preConstructedMessage
    const activeFilePreprocessingKeysRef = useRef(new Set<string>())
    useEffect(() => {
      draftMessageIdRef.current = preConstructedMessage.draftMessageId
    }, [preConstructedMessage.draftMessageId])
    const pictureKeys = preConstructedMessage.pictureKeys || []
    const attachments = preConstructedMessage.attachments || []

    const { read: headerRead, header: sessionHeader } = useSessionPresentation(sessionId || null)
    const currentSession = sessionHeader
    const contextPending = !isNewSession && (!headerRead || !tokenEstimationEnabled)
    const { sessionSettings: currentSessionMergedSettings } = useSessionSettings(sessionId || null)
    const controls = useSessionControls(currentSession, sessionId)
    const sessionLocks = controls.locks
    const submitAvailability = getSubmitAvailability(sessionLocks)
    // While replies stream, an empty draft shows Stop; entering content turns
    // the same control back into Send so it can be queued. The hard block
    // (pause decision) remains an independent axis; a running compression
    // turns into queue mode in work mode (see submitBlocked below).
    const generating = submitAvailability.control === 'stop'
    const generatingCount = sessionLocks.generatingReplyCount
    const isAwaitingPauseDecision = sessionLocks.awaitingPauseDecision
    // Every pause holds the input read-only, so the pending-action bar takes over
    // its slot instead of stacking above a dead text field. Same predicate the bar
    // renders on, so the slot never ends up empty.
    const pauseTakeover = !isNewSession && sessionLocks.awaitingPauseDecision

    const skillMenuOpen = skillCommandQuery !== null && matchingInputSkills.length > 0 && !isAwaitingPauseDecision

    // Floating UI autoUpdate：跟随 anchor（含纯 position 变化的响应式过渡），替代手写 RO/rAF 状态机
    useLayoutEffect(() => {
      if (!skillMenuOpen) return
      const reference = skillMenuAnchorRef.current
      const floating = skillMenuFloatingRef.current
      if (!reference || !floating) return

      return autoUpdate(reference, floating, () => {
        void computePosition(reference, floating, {
          placement: 'top-start',
          strategy: 'fixed',
          middleware: [
            offset(4),
            flip({ padding: 8 }),
            shift({ padding: 8 }),
            size({
              padding: 8,
              apply({ availableHeight, rects, elements }) {
                Object.assign(elements.floating.style, {
                  maxHeight: `${Math.max(48, Math.min(208, availableHeight))}px`,
                  width: `${rects.reference.width}px`,
                })
              },
            }),
          ],
        }).then(({ x, y, strategy }) => {
          Object.assign(floating.style, {
            position: strategy,
            left: `${x}px`,
            top: `${y}px`,
          })
        })
      })
    }, [skillMenuOpen, matchingInputSkills.length])

    const { providers } = useProviders()
    const {
      effectiveProviderOptions,
      modelInfo,
      reasoningModelInfo,
      selectedProviderInfo,
      settingsPatch: reasoningSettingsPatch,
      handleReasoningLevelChange,
      markSettingsCommitted: markReasoningSettingsCommitted,
      waitForPendingPersist: waitForReasoningPersist,
    } = useReasoningControlState({
      currentSessionId,
      isNewSession,
      model,
      providers,
      sessionProviderOptions: resolveReasoningProviderOptions(
        currentSessionMergedSettings,
        model?.provider,
        model?.modelId
      ),
    })

    const { knowledgeBases, toggleKnowledgeBase, clearKnowledgeBases } = useKnowledgeBase({ isNewSession, sessionId })
    const selectedKnowledgeBaseIds = useMemo(() => knowledgeBases.map((kb) => kb.id), [knowledgeBases])

    // Agent mode value for conditional toolbar rendering
    const agentModeEntry = useSessionAgentMode(currentSessionId || 'new')
    const sessionMode = resolveSessionMode(agentModeEntry.value)
    // Chat mode has no message queue (mode policy): streaming keeps the Stop
    // control and submits are blocked with the standard generating notice.
    // Items already queued before the mode split still drain in order.
    const queueEnabled = isActionAvailableInMode('queue-message', sessionMode)
    // Same mode policy as the queue bar's "Send now": interjecting into the
    // running reply is a work-mode capability.
    const steeringEnabled = isActionAvailableInMode('steer-queued-message', sessionMode)
    const canCreateThread = isActionAvailableInMode('create-thread', sessionMode)

    const [showCompressionModal, setShowCompressionModal] = useState(false)
    const compressionSessionIdRef = useRef(sessionId)
    compressionSessionIdRef.current = sessionId
    const openCompressionModal = useCallback(async () => {
      if (!sessionId || isNewSession) return
      try {
        const read = await rendererApplication.sessions.getSessionHeader(sessionId)
        if (read && compressionSessionIdRef.current === sessionId) setShowCompressionModal(true)
      } catch (error) {
        if (compressionSessionIdRef.current === sessionId) {
          toastActions.add(`${t('Failed')}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }, [sessionId, isNewSession, currentSession, t])

    const [isSubmitting, setIsSubmitting] = useState(false)
    const activeSubmitRef = useRef<{ token: symbol; startedWhileGenerating: boolean } | null>(null)
    const [unreadyAttachmentSubmitPrompt, setUnreadyAttachmentSubmitPrompt] = useState<{
      opened: boolean
      count: number
    }>({ opened: false, count: 0 })

    const flushPreConstructedMessage = useCallback(() => {
      clearTimeout(debouncedUpdateTimerRef.current)
      const text = latestInputRef.current
      const constructedMessage = sessionHelpers.constructUserMessage(
        preConstructedMessage.draftMessageId,
        text,
        pictureKeys,
        preConstructedMessage.preprocessedFiles,
        []
      )
      setPreConstructedMessage((prev) => ({
        ...prev,
        text,
        pictureKeys,
        attachments,
        links: [],
        message: constructedMessage,
      }))
    }, [
      preConstructedMessage.draftMessageId,
      pictureKeys,
      attachments,
      preConstructedMessage.preprocessedFiles,
      setPreConstructedMessage,
    ])

    const flushRef = useRef(flushPreConstructedMessage)
    flushRef.current = flushPreConstructedMessage

    // When non-text deps change (pictures, attachments), flush immediately
    useEffect(() => {
      flushRef.current()
    }, [flushPreConstructedMessage])

    const pictureInputRef = useRef<HTMLInputElement | null>(null)
    const fileInputRef = useRef<HTMLInputElement | null>(null)
    const audioInputRef = useRef<HTMLInputElement | null>(null)
    const [transcribingAudio, setTranscribingAudio] = useState(false)

    // Check if any preprocessing is in progress
    const isPreprocessing = useMemo(() => {
      const hasProcessingFiles = Object.values(preConstructedMessage.preprocessingStatus.files || {}).some(
        (status) => status === 'processing'
      )
      return hasProcessingFiles
    }, [preConstructedMessage.preprocessingStatus])

    // Check if any preprocessing has errors
    const hasPreprocessErrors = useMemo(() => {
      const hasErrorFiles = Object.values(preConstructedMessage.preprocessingStatus.files || {}).some(
        (status) => status === 'error'
      )
      return hasErrorFiles
    }, [preConstructedMessage.preprocessingStatus])

    const hasBlockedSessionRagFiles = useMemo(
      () =>
        preConstructedMessage.preprocessedFiles.some(
          (file) => file.ragMode === 'session-retrieval' && file.sessionAttachmentAvailability === 'blocked'
        ),
      [preConstructedMessage.preprocessedFiles]
    )
    const hasSessionRetrievalFiles = useMemo(
      () =>
        preConstructedMessage.preprocessedFiles.some(
          (file) => file.ragMode === 'session-retrieval' && file.sessionAttachmentAvailability !== 'blocked'
        ),
      [preConstructedMessage.preprocessedFiles]
    )
    const hasLargeAttachmentWarning = useMemo(
      () =>
        preConstructedMessage.preprocessedFiles.some(
          (file) =>
            file.sessionAttachmentWarningReason === sessionHelpers.SESSION_ATTACHMENT_RAG_LARGE_ATTACHMENT_WARNING
        ),
      [preConstructedMessage.preprocessedFiles]
    )

    const disableSubmit = useMemo(
      () => !(hasTextContent || attachments?.length || pictureKeys?.length || voiceDictating),
      [hasTextContent, attachments, pictureKeys, voiceDictating]
    )
    const currentQueueLength = useStore(messageQueueStore, (state) =>
      currentSessionId ? (state.queues[currentSessionId]?.length ?? 0) : 0
    )

    const preprocessedSessionAttachmentIds = useMemo(
      () =>
        Array.from(
          new Set(
            preConstructedMessage.preprocessedFiles.flatMap((file) =>
              file.sessionAttachmentId ? [file.sessionAttachmentId] : []
            )
          )
        ),
      [preConstructedMessage.preprocessedFiles]
    )
    const [recoveringPreprocessedAttachmentIds, setRecoveringPreprocessedAttachmentIds] = useState<number[]>([])
    const recoveringPreprocessedAttachmentIdsRef = useRef(new Set<number>())
    const { data: preprocessedAttachmentStates = [], refetch: refetchPreprocessedAttachmentStates } = useQuery<
      SessionAttachment[]
    >({
      queryKey: [
        'input-box-session-attachment-rag-attachments',
        ...[...preprocessedSessionAttachmentIds].sort((a, b) => a - b),
      ],
      queryFn: () => {
        if (!platform.isDesktopLike || preprocessedSessionAttachmentIds.length === 0) {
          return []
        }
        return platform.getSessionAttachmentRagController().getAttachments(preprocessedSessionAttachmentIds)
      },
      enabled: platform.isDesktopLike && preprocessedSessionAttachmentIds.length > 0,
      refetchInterval: (query): number | false => {
        const attachments = (query.state.data as SessionAttachment[] | undefined) ?? []
        return shouldRefetchSessionAttachmentStates(attachments, preprocessedSessionAttachmentIds.length) ? 1500 : false
      },
      // This query reads local IPC state, so browser offline/focus state must not pause progress updates.
      networkMode: 'always',
      refetchIntervalInBackground: true,
      refetchOnWindowFocus: 'always',
    })
    const preprocessedAttachmentIndexStatusMap = useMemo(
      () => new Map(preprocessedAttachmentStates.map((attachment) => [attachment.id, attachment.indexStatus])),
      [preprocessedAttachmentStates]
    )
    const preprocessedAttachmentErrorMap = useMemo(
      () => new Map(preprocessedAttachmentStates.map((attachment) => [attachment.id, attachment.error])),
      [preprocessedAttachmentStates]
    )
    const preprocessedAttachmentResumableMap = useMemo(
      () => new Map(preprocessedAttachmentStates.map((attachment) => [attachment.id, attachment.resumable])),
      [preprocessedAttachmentStates]
    )
    const preprocessedAttachmentProgressMap = useMemo(
      () =>
        new Map(
          preprocessedAttachmentStates.map((attachment) => [
            attachment.id,
            {
              totalChunks: attachment.totalChunks ?? 0,
              embeddedChunks: attachment.embeddedChunks ?? 0,
              indexingStage: attachment.indexingStage,
              processingStartedAt: attachment.processingStartedAt,
            },
          ])
        ),
      [preprocessedAttachmentStates]
    )
    const recoverPreprocessedAttachment = useCallback(
      async (attachmentId: number) => {
        if (!platform.isDesktopLike || recoveringPreprocessedAttachmentIdsRef.current.has(attachmentId)) {
          return
        }
        recoveringPreprocessedAttachmentIdsRef.current.add(attachmentId)
        setRecoveringPreprocessedAttachmentIds((prev) => [...prev, attachmentId])
        try {
          await platform.getSessionAttachmentRagController().retryAttachment(attachmentId)
          toastActions.add(t('Queued'))
          await refetchPreprocessedAttachmentStates()
        } catch (error) {
          toastActions.add(`${t('Failed')}: ${error instanceof Error ? error.message : String(error)}`)
        } finally {
          recoveringPreprocessedAttachmentIdsRef.current.delete(attachmentId)
          setRecoveringPreprocessedAttachmentIds((prev) => prev.filter((id) => id !== attachmentId))
        }
      },
      [refetchPreprocessedAttachmentStates, t]
    )
    useEffect(() => {
      if (preprocessedAttachmentStates.length === 0) {
        return
      }
      setPreConstructedMessage((prev) => {
        const result = mergeSessionAttachmentStatesIntoFiles(prev.preprocessedFiles, preprocessedAttachmentStates)
        return result.changed ? { ...prev, preprocessedFiles: result.files } : prev
      })
    }, [preprocessedAttachmentStates, setPreConstructedMessage])
    const modelSelectorDisplayText = useMemo(() => {
      if (!model) {
        return t('Select Model')
      }
      const modelInfo = (selectedProviderInfo?.models || selectedProviderInfo?.defaultSettings?.models)?.find(
        (m) => m.modelId === model.modelId
      )
      return `${modelInfo?.nickname || model.modelId}`
    }, [selectedProviderInfo, model, t])

    // When agent mode is on, block models that don't support agent tools in the model selector.
    const agentModeDisabledMessage = t('This model does not support Agent Mode')
    const modelDisabledCheck = useCallback(
      (m: ProviderModelInfo, providerId?: string) => {
        if (agentModeEntry.value !== 'on') return undefined
        if (!supportsModelToolUse(m, 'agent', providerId)) return agentModeDisabledMessage
        return undefined
      },
      [agentModeDisabledMessage, agentModeEntry.value]
    )

    // Check model tool use capabilities for agent mode and file handling.
    // Uses 'agent' scope as the gate — models with weak function calling
    // (e.g. DeepSeek V3/R1) return false, disabling agent mode entirely.
    const {
      modelSupportToolUseForFile,
      modelSupportsAgentMode,
      isModelToolCapabilityFetched,
      isModelToolCapabilityLoading,
      isModelToolCapabilityError,
    } = useModelToolCapabilities(model, currentSessionMergedSettings)
    const showSessionRetrievalToolWarning =
      hasSessionRetrievalFiles && isModelToolCapabilityFetched && !modelSupportToolUseForFile
    const agentModeUIState = useMemo(
      () => getAgentModeUIState(agentModeEntry, model ? modelSupportsAgentMode : true),
      [agentModeEntry, model, modelSupportsAgentMode]
    )

    const licenseKey = useSettingsStore((state) => state.licenseKey)
    const licenseDetail = useSettingsStore((state) => state.licenseDetail)
    const licensePlanName = useSettingsStore((state) => state.licensePlanName)
    const sandboxQuery = useQuery({
      queryKey: [
        'token-estimation-sandbox',
        agentModeEntry.value,
        modelSupportsAgentMode,
        currentSessionMergedSettings?.workingDirectories,
        licenseKey,
        licenseDetail,
        licensePlanName,
      ],
      queryFn: () =>
        resolveTokenSandboxMode(
          agentModeEntry.value === 'on',
          modelSupportsAgentMode,
          currentSessionMergedSettings ?? {}
        ),
      enabled: agentModeEntry.value === 'on' && isModelToolCapabilityFetched,
      staleTime: 0,
    })
    const sandboxMode = agentModeEntry.value === 'on' && sandboxQuery.data === true
    const policyPending = isModelToolCapabilityLoading || (agentModeEntry.value === 'on' && sandboxQuery.isLoading)

    const language = useSettingsStore((state) => state.language)
    // Calculate the live input and selected-history token counts.
    const {
      contextTokens,
      currentInputTokens,
      totalTokens,
      isCalculating: tokensCalculating,
      isCurrentInputApproximate,
      isTotalApproximate: tokensTotalApproximate,
      isContextApproximate,
      isContextCalculating: tokensContextCalculating,
      pendingContextMessages,
      messageCount,
      exactDraftTokens,
    } = useContextTokens({
      sessionId: currentSessionId || null,
      revision: headerRead?.revision,
      enabled: tokenEstimationEnabled,
      historyPaused: isSubmitting || sessionLocks.anyReplyGenerating,
      settings: currentSessionMergedSettings || {},
      model,
      modelSupportToolUseForFile,
      sandboxMode,
      constructedMessage: preConstructedMessage.message,
      language,
    })
    const isCalculating = contextPending || policyPending || tokensCalculating
    const isTotalApproximate =
      contextPending || policyPending || isModelToolCapabilityError || sandboxQuery.isError || tokensTotalApproximate
    const isContextCalculating = contextPending || tokensContextCalculating

    const globalAutoCompaction = useSettingsStore((state) => state.autoCompaction)
    const isCompacting = useIsCompactionInProgress(isNewSession ? undefined : currentSessionId)

    // The session-level share of the submit gate comes from the shared
    // availability model; the remaining flags are renderer-local draft state.
    const submitInProgress = isSubmitting && !generating
    // Work mode keeps the composer usable while a compression runs: a draft
    // queues behind it and delivers when the summary settles (the queue drain
    // serializes on the session generation lock the summary holds). Chat mode
    // keeps the hard block.
    const compactionBlocking = submitAvailability.blockReason === 'compaction'
    const compactionQueable = compactionBlocking && queueEnabled
    const inputReadOnly = submitAvailability.blockReason !== undefined && !compactionQueable
    const submitBlocked =
      disableSubmit ||
      isPreprocessing ||
      submitInProgress ||
      inputReadOnly ||
      hasPreprocessErrors ||
      hasBlockedSessionRagFiles ||
      stopGenerationStatus !== 'idle'
    const submitControl = getSubmitControl({
      generating,
      compactionBlocking,
      hasDraft: !disableSubmit,
      canQueueDraft: !submitBlocked && currentQueueLength < MAX_QUEUED_MESSAGES,
      queueEnabled,
      sessionType,
      hasModel: Boolean(model),
    })
    const showingStopControl = submitControl === 'stop'
    const submitControlLabel =
      stopGenerationStatus === 'stopping'
        ? t('Stopping...')
        : stopGenerationStatus === 'failed'
          ? t('Retry stopping')
          : submitControl === 'queue'
            ? compactionBlocking
              ? t('Will send after the compression finishes')
              : t('Will send after the current response finishes')
            : submitControl === 'stop'
              ? generatingCount > 1
                ? t('Stop all {{n}} replies', { n: generatingCount })
                : t('Stop')
              : t('Send')
    const composerPlaceholder = getComposerPlaceholder({
      blockReason: submitAvailability.blockReason,
      generating,
      queueEnabled,
    })

    const autoCompactionEnabled = useMemo(() => {
      if (!sessionHeader) return globalAutoCompaction ?? true
      return isAutoCompactionEnabled(sessionHeader.settings, settingsStore.getState())
    }, [sessionHeader, globalAutoCompaction])

    const effectiveContextWindow = useMemo(() => {
      if (!model?.modelId) return null
      return getModelContextWindowSync({
        providerId: model.provider,
        modelId: model.modelId,
        contextWindow: modelInfo?.contextWindow,
      })
    }, [modelInfo?.contextWindow, model?.modelId, model?.provider, modelRegistryVersion])
    const contextWindowKnown = effectiveContextWindow !== null

    // Calculate token usage percentage
    const tokenPercentage = useMemo(() => {
      if (contextPending || !effectiveContextWindow || effectiveContextWindow <= 0) return null
      return Math.round((totalTokens / effectiveContextWindow) * 100)
    }, [totalTokens, effectiveContextWindow, contextPending])

    const handleAutoCompactionChange = useCallback(
      async (enabled: boolean) => {
        if (!currentSessionId || isNewSession) return
        await rendererApplication.sessions.updateSessionHeader(currentSessionId, (session) => {
          if (!session) {
            throw new Error('Session not found')
          }
          return {
            ...session,
            settings: {
              ...session.settings,
              autoCompaction: enabled,
            },
          }
        })
      },
      [currentSessionId, isNewSession]
    )

    const {
      pending: threadActionPending,
      canRollback: showRollbackThreadButton,
      start: startNewThread,
      rollback: rollbackThread,
      dismissUndo: dismissThreadRollback,
    } = useThreadCreation({
      sessionId: currentSessionId || 'new',
      create: onStartNewThread,
      onError: (error) => toastActions.add(`${t('Failed')}: ${error instanceof Error ? error.message : String(error)}`),
    })

    useImperativeHandle(
      ref,
      () => ({
        // 暂时并没有用到，还是使用了之前atom的方案
        setQuote: (data) => {
          messageInputFieldRef.current?.setValue((prev) => `${prev}\n\n${data}`)
          dom.focusMessageInput()
          dom.setMessageInputCursorToEnd()
        },
        getInput: () => latestInputRef.current,
        setInput: (text) => {
          messageInputFieldRef.current?.setValue(text)
        },
        submitInput: (text, action) => {
          messageInputFieldRef.current?.setValue(text)
          latestInputRef.current = text
          setPendingDraftSubmit({
            text,
            needGenerating: action !== 'send-without-response',
            options: { steer: action === 'steer' },
          })
        },
      }),
      []
    )

    const { addInputBoxHistory, getPreviousHistoryInput, getNextHistoryInput, resetHistoryIndex } = useInputBoxHistory()
    resetHistoryIndexRef.current = resetHistoryIndex

    type InsertFilesOptions = { source?: 'pasted-text' }
    const modelSelectorControllerRef = useRef<ModelSelectorController>(null)
    const missingModelPromptOpenRef = useRef(false)
    const missingModelPromptAbortRef = useRef<AbortController>()
    useEffect(() => () => missingModelPromptAbortRef.current?.abort(), [currentSessionId])
    const handleSubmitRef = useRef<(needGenerating?: boolean, options?: SubmitOptions) => void>(() => {})
    const missingModelPromptMountedRef = useRef(true)
    const missingModelPromptSessionRef = useRef(currentSessionId)
    missingModelPromptSessionRef.current = currentSessionId
    useEffect(() => {
      missingModelPromptMountedRef.current = true
      return () => {
        missingModelPromptMountedRef.current = false
      }
    }, [])
    const getPreviousHistoryInputRef = useRef(getPreviousHistoryInput)
    getPreviousHistoryInputRef.current = getPreviousHistoryInput
    const getNextHistoryInputRef = useRef(getNextHistoryInput)
    getNextHistoryInputRef.current = getNextHistoryInput
    const insertFilesRef = useRef<(files: File[], options?: InsertFilesOptions) => void>(() => {})

    const handleSubmit = async (needGenerating = true, options: SubmitOptions = {}) => {
      if (voiceDictating) {
        voiceSubmitArgsRef.current = [needGenerating, options]
        voice.stopAndSend()
        return
      }
      const submitAction = getSubmitAction({
        generating,
        compactionBlocking,
        needGenerating,
        sessionType,
        queueLength: currentSessionId ? (messageQueueStore.getState().queues[currentSessionId]?.length ?? 0) : 0,
        blockedForOtherReasons:
          disableSubmit ||
          submitInProgress ||
          isPreprocessing ||
          (submitAvailability.blockReason !== undefined && !compactionQueable) ||
          hasPreprocessErrors ||
          hasBlockedSessionRagFiles ||
          stopGenerationStatus !== 'idle',
        queueEnabled,
        hasModel: Boolean(model),
      })
      if (
        submitAction === 'block' ||
        submitAction === 'missing-model' ||
        (submitAction !== 'send' && !currentSessionId)
      ) {
        // Compaction and approval blocks keep the standard notice. A generating
        // reply is handled by the queue action in work mode; in chat mode the
        // queue is disabled, so surface the generating lock notice instead.
        if (submitAvailability.blockReason) {
          void notifySessionLockBlocked(submitAvailability.blockReason, t)
        } else if (generating && needGenerating && !queueEnabled) {
          void notifySessionLockBlocked('generating', t)
        } else if (submitAction === 'missing-model') {
          if (!missingModelPromptOpenRef.current) {
            missingModelPromptOpenRef.current = true
            const controller = new AbortController()
            missingModelPromptAbortRef.current = controller
            const promptSessionId = currentSessionId
            const isPromptCurrent = () =>
              missingModelPromptMountedRef.current && missingModelPromptSessionRef.current === promptSessionId
            try {
              await promptForMissingModel({
                providerCount: providers.length,
                signal: controller.signal,
                t: (key) => String(t(key)),
                openProviders: () => {
                  if (isPromptCurrent()) navigateToSettings('provider')
                },
                openModelSelector: () => {
                  if (isPromptCurrent()) modelSelectorControllerRef.current?.open()
                },
              })
            } finally {
              if (missingModelPromptAbortRef.current === controller) missingModelPromptAbortRef.current = undefined
              missingModelPromptOpenRef.current = false
            }
          }
        }
        return
      }
      if (generating && activeSubmitRef.current?.startedWhileGenerating === false) {
        activeSubmitRef.current = null
      }
      if (activeSubmitRef.current) return
      const submitAttempt = Symbol('input-submit')
      activeSubmitRef.current = { token: submitAttempt, startedWhileGenerating: generating }
      const finishSubmitting = () => {
        if (activeSubmitRef.current?.token !== submitAttempt) return
        activeSubmitRef.current = null
        setIsSubmitting(false)
      }
      setIsSubmitting(true)
      try {
        let preprocessedFilesForSubmit = preConstructedMessage.preprocessedFiles
        const submitSessionAttachmentIds = Array.from(
          new Set(
            preprocessedFilesForSubmit.flatMap((file) => (file.sessionAttachmentId ? [file.sessionAttachmentId] : []))
          )
        )
        if (platform.isDesktopLike && submitSessionAttachmentIds.length > 0) {
          const latestAttachmentStates = await platform
            .getSessionAttachmentRagController()
            .getAttachments(submitSessionAttachmentIds)
          const result = mergeSessionAttachmentStatesIntoFiles(preprocessedFilesForSubmit, latestAttachmentStates)
          preprocessedFilesForSubmit = result.files
          if (result.changed) {
            setPreConstructedMessage((prev) => ({ ...prev, preprocessedFiles: result.files }))
          }
        }
        const unreadySessionAttachments = preprocessedFilesForSubmit.filter(
          (file) =>
            file.ragMode === 'session-retrieval' &&
            file.sessionAttachmentAvailability !== 'blocked' &&
            (file.sessionAttachmentIndexStatus ?? 'pending') !== 'ready'
        )
        if (unreadySessionAttachments.length > 0 && !options.allowUnreadySessionAttachments) {
          setUnreadyAttachmentSubmitPrompt({
            opened: true,
            count: unreadySessionAttachments.length,
          })
          return
        }

        // Build the message with the latest input text, bypassing debounce delay
        const latestMessage = sessionHelpers.constructUserMessage(
          preConstructedMessage.draftMessageId,
          latestInputRef.current,
          pictureKeys,
          preprocessedFilesForSubmit,
          []
        )
        if (!latestMessage) {
          console.error('No constructed message available')
          return
        }

        // Hand the worker's exact draft count to the send path on the message
        // itself; the projection check inside skips a draft edited since.
        const outgoingMessage = seedExactDraftTokens(latestMessage, exactDraftTokens)

        if (platform.type === 'mobile' && agentModeUIState.isActive) {
          const [{ capacitorWorkspace }, { currentBlobStorage }] = await Promise.all([
            import('@/packages/mobile-work-mode/runtime'),
            import('@/adapters/CurrentBlobStorage'),
          ])
          await capacitorWorkspace.preflight(sessionId || 'new', [outgoingMessage], currentBlobStorage)
        }

        if (
          (submitAction === 'queue' || submitAction === 'queue-resume') &&
          currentSessionId &&
          (messageQueueStore.getState().queues[currentSessionId]?.length ?? 0) >= MAX_QUEUED_MESSAGES
        ) {
          toastActions.add(t('Message queue is full'))
          return
        }

        // Cancel any pending debounce so it won't overwrite the reset after send
        clearTimeout(debouncedUpdateTimerRef.current)

        const messageTextForHistory = latestMessage.contentParts.find((p) => p.type === 'text')?.text || ''

        const finalizeUserMessageDraft = () => {
          // clearDraft updates the child on its next render; clear the parent's
          // immediate source too so a following submit cannot reuse this text.
          latestInputRef.current = ''
          setHasTextContent(false)
          messageInputFieldRef.current?.clearDraft()
          draftMessageIdRef.current = undefined
          setPreConstructedMessage({
            draftMessageId: undefined,
            text: '',
            pictureKeys: [],
            attachments: [],
            links: [],
            preprocessedFiles: [],
            preprocessedLinks: [],
            preprocessingStatus: {
              files: {},
              links: {},
            },
            preprocessingPromises: {
              files: new Map(),
              links: new Map(),
            },
            message: undefined,
          })
          dismissThreadRollback()
          markReasoningSettingsCommitted()
          if (platform.type !== 'mobile' && messageTextForHistory) {
            addInputBoxHistory(messageTextForHistory)
          }
        }

        if (submitAction === 'queue' || submitAction === 'queue-resume') {
          if (!currentSessionId) {
            return
          }
          // Queued delivery reads session settings later; a dirty reasoning-level
          // change must land before finalize clears its state (same as the send path).
          await waitForReasoningPersist()
          const enqueueResult = enqueueUserMessage(
            currentSessionId,
            outgoingMessage,
            headerRead?.summary.lastNonSummaryMessageId
          )
          if (enqueueResult !== 'queued') {
            // The draft is kept in both failure cases — it is the only copy of the text.
            toastActions.add(enqueueResult === 'full' ? t('Message queue is full') : t('Failed to queue the message'))
            return
          }
          finalizeUserMessageDraft()
          // The send shortcut asked this draft to interject: the reply streaming
          // right now consumes it at its next step instead of letting it wait
          // for the turn to end. Only a running reply has a consumer to hand it
          // to; behind a compression the item simply keeps its place in line.
          if (options.steer && generating && steeringEnabled) {
            requestSteerQueuedMessage(currentSessionId, outgoingMessage.id)
          }
          if (submitAction === 'queue-resume') {
            resumeQueueAndDrain(currentSessionId)
          }
          trackingEvent('send_message', { event_category: 'user' })
          return
        }

        const params = {
          constructedMessage: outgoingMessage,
          needGenerating,
          settingsPatch: reasoningSettingsPatch,
          onUserMessageReady: finalizeUserMessageDraft,
        }

        // Ensure an in-flight reasoning-level persist has landed before generation reads session settings
        await waitForReasoningPersist()

        await onSubmit?.(params)

        trackingEvent('send_message', { event_category: 'user' })
      } catch (e) {
        console.error('Error submitting message:', e)
        toastActions.add((e as Error)?.message || t('An error occurred while sending the message.'))
      } finally {
        finishSubmitting()
      }
    }
    handleSubmitRef.current = handleSubmit
    const handleSendButtonClick = () => void handleSubmitRef.current()

    useEffect(() => {
      if (!pendingDraftSubmit || (pendingDraftSubmit.text.trim() && !hasTextContent)) return
      setPendingDraftSubmit(undefined)
      if (pendingDraftSubmit.options.steer && disableSubmit && currentSessionId) {
        requestSteerFirstQueuedMessage(currentSessionId)
      } else {
        handleSubmitRef.current(pendingDraftSubmit.needGenerating, pendingDraftSubmit.options)
      }
    }, [pendingDraftSubmit, hasTextContent, disableSubmit, currentSessionId])

    const onKeyDown = useCallback(
      (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
        if (skillCommandQuery !== null && matchingInputSkills.length > 0) {
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            setSkillCommandSelectedIndex((index) => (index + 1) % matchingInputSkills.length)
            return
          }
          if (event.key === 'ArrowUp') {
            event.preventDefault()
            setSkillCommandSelectedIndex(
              (index) => (index - 1 + matchingInputSkills.length) % matchingInputSkills.length
            )
            return
          }
          if (event.key === 'Enter' || event.key === 'Tab') {
            event.preventDefault()
            const selectedSkill = matchingInputSkills[skillCommandSelectedIndex]
            if (selectedSkill) {
              insertSkillCommand(selectedSkill.name)
            }
            return
          }
        }
        if (skillCommandQuery !== null && event.key === 'Escape') {
          event.preventDefault()
          updateSkillCommandQuery(null)
          return
        }

        const enterAction = resolveComposerEnterAction(
          event,
          shortcuts,
          Boolean(steeringEnabled && generating && currentSessionId)
        )
        if (enterAction === 'steer' && currentSessionId) {
          event.preventDefault()
          if (!disableSubmit) {
            handleSubmitRef.current(true, { steer: true })
          } else {
            requestSteerFirstQueuedMessage(currentSessionId)
          }
          return
        }

        // 发送消息
        if (enterAction === 'send') {
          if (platform.type === 'mobile' && isSmallScreen && shortcuts.inputBoxSendMessage === 'Enter') {
            // 移动端点击回车不会发送消息
            return
          }
          event.preventDefault()
          handleSubmitRef.current()
          return
        }

        // 发送消息但不生成回复
        if (enterAction === 'send-without-response') {
          event.preventDefault()
          handleSubmitRef.current(false)
          return
        }

        // 向上向下键翻阅历史消息
        const currentInput = latestInputRef.current
        const inputElement = messageInputFieldRef.current?.getElement()
        if (
          (event.key === 'ArrowUp' || event.key === 'ArrowDown') &&
          inputElement &&
          inputElement === document.activeElement && // 聚焦在输入框
          (currentInput.length === 0 || window.getSelection()?.toString() === currentInput) // 要么为空，要么输入框全选
        ) {
          event.preventDefault()
          if (event.key === 'ArrowUp') {
            const previousInput = getPreviousHistoryInputRef.current()
            if (previousInput !== undefined) {
              messageInputFieldRef.current?.setValue(previousInput)
              setTimeout(() => inputElement?.select(), 10)
            }
          } else if (event.key === 'ArrowDown') {
            const nextInput = getNextHistoryInputRef.current()
            if (nextInput !== undefined) {
              messageInputFieldRef.current?.setValue(nextInput)
              setTimeout(() => inputElement?.select(), 10)
            }
          }
        }

        // Prevent Chromium's native Escape behaviour which reverts textarea
        // value to its defaultValue, causing controlled-input state to desync.
        if (event.key === 'Escape') {
          event.preventDefault()
          messageInputFieldRef.current?.getElement()?.blur()
        }
      },
      [
        currentSessionId,
        disableSubmit,
        generating,
        insertSkillCommand,
        isSmallScreen,
        matchingInputSkills,
        shortcuts,
        skillCommandQuery,
        skillCommandSelectedIndex,
        steeringEnabled,
        updateSkillCommandQuery,
      ]
    )

    const handleSelectModel = useCallback(
      async (provider: string, modelId: string) => {
        if (!onSelectModel) {
          return
        }
        if (model?.provider === provider && model?.modelId === modelId) {
          return
        }
        if (
          !(await confirmModelSwitchIfNeeded(
            !isNewSession &&
              !!sessionId &&
              (await rendererApplication.sessions.shouldConfirmPromptCacheBreak(sessionId, {
                mode: sessionMode,
                maxContextMessageCount: currentSessionMergedSettings.maxContextMessageCount,
              }))
          ))
        ) {
          return
        }
        onSelectModel(provider, modelId)
      },
      [
        sessionId,
        currentSessionMergedSettings.maxContextMessageCount,
        isNewSession,
        model?.modelId,
        model?.provider,
        onSelectModel,
        sessionMode,
      ]
    )

    const startFilePreprocessing = (file: File, options: InsertFilesOptions = {}) => {
      const fileKey = StorageKeyGenerator.fileUniqKey(file)
      activeFilePreprocessingKeysRef.current.add(fileKey)

      // 异步预处理文件，失败时标记为 error，并吞掉异常避免 Promise.all reject
      return sessionHelpers
        .prepareFileAttachment(
          file,
          { provider: model?.provider || '', modelId: model?.modelId || '' },
          { agentMode: isAgentModeActive, source: options.source }
        )
        .then(async (preprocessedFile) => {
          if (!activeFilePreprocessingKeysRef.current.has(fileKey)) {
            return
          }

          let nextPreprocessedFile: PreprocessedFile = preprocessedFile
          if (platform.isDesktopLike) {
            const draftMessageId = draftMessageIdRef.current || uuidv4()
            const indexedFile = await startPreparedSessionAttachmentIndexing({
              file,
              preparedFile: nextPreprocessedFile,
              sessionId: currentSessionId || 'new',
              draftMessageId,
              shouldContinue: () => activeFilePreprocessingKeysRef.current.has(fileKey),
            })
            if (!indexedFile) {
              return
            }
            nextPreprocessedFile = indexedFile
            if (indexedFile.draftMessageId) {
              draftMessageIdRef.current = indexedFile.draftMessageId
            }
          }

          setPreConstructedMessage((prev) =>
            onFileProcessed(prev, file, nextPreprocessedFile, 20, { fileKeys: [fileKey] })
          )
        })
        .catch((error) => {
          if (!activeFilePreprocessingKeysRef.current.has(fileKey)) {
            return
          }
          setPreConstructedMessage((prev) =>
            onFileProcessed(
              prev,
              file,
              {
                file,
                content: '',
                storageKey: '',
                error: (error as Error)?.message || 'Failed to preprocess the file.',
              },
              20,
              { fileKeys: [fileKey] }
            )
          )
        })
        .finally(() => {
          activeFilePreprocessingKeysRef.current.delete(fileKey)
        })
    }

    // Desktop execution accepts arbitrary files; mobile execution uses its local document formats.
    const isAgentModeActive = agentModeUIState.isActive
    const [chatExportPromptQueue, setChatExportPromptQueue] = useState<ChatExportPromptBatch[]>([])
    const pendingImportedSessionIdRef = useRef<string | null>(null)
    const exportDetectControllersRef = useRef<Set<AbortController>>(new Set())

    useEffect(() => {
      const controllers = exportDetectControllersRef.current
      return () => {
        for (const controller of controllers) controller.abort()
        controllers.clear()
      }
    }, [])

    const attachFilesDirectly = async (files: File[], options: InsertFilesOptions = {}) => {
      const MAX_IMAGES = MAX_CHAT_IMAGE_ATTACHMENTS
      const MAX_ATTACHMENTS = 20
      // 用本地累加器跟踪本次新增数量：同步循环内 state/ref 可能尚未刷新，靠它做无竞态的限额判断
      let imageCount = preConstructedMessageRef.current.pictureKeys?.length || 0
      let attachmentCount = preConstructedMessageRef.current.attachments?.length || 0
      let droppedImages = 0
      let droppedAttachments = 0

      for (const file of files) {
        // 文件和图片插入方法复用，会导致 svg、gif 这类不支持的图片也被插入，但暂时没看到有什么问题
        if (file.type.startsWith('image/')) {
          // Skip excess images before transcoding or storing their blobs.
          if (imageCount >= MAX_IMAGES) {
            droppedImages++
            continue
          }
          try {
            const base64 = await picUtils.getImageBase64AndResize(file)
            const key = StorageKeyGenerator.picture('input-box')
            await saveBlob.mutateAsync({ key, value: base64 })
            setPreConstructedMessage((prev) => ({
              ...prev,
              pictureKeys: [...(prev.pictureKeys || []), key].slice(0, MAX_IMAGES),
            }))
            imageCount++
          } catch (error) {
            toastActions.add(
              t('Failed to upload {{filename}}: {{error}}', {
                filename: file.name,
                error:
                  error instanceof Error
                    ? error.message
                    : t('Failed to parse file. Please try again or use a different file format.'),
              })
            )
          }
        } else {
          if (platform.type === 'mobile' && isAgentModeActive) {
            if (file.size > LOCAL_WORK_ATTACHMENT_MAX_BYTES) {
              toastActions.add(t('Work Mode attachments must be {{limit}} or smaller.', { limit: '10 MB' }))
              continue
            }
            if (!isLocalWorkAttachment(file.name)) {
              toastActions.add(
                t(
                  'Work Mode supports text, PDF, Word (.doc/.docx), Excel (.xls/.xlsx), and PowerPoint (.ppt/.pptx) files.'
                )
              )
              continue
            }
          }
          if (file.size > KNOWLEDGE_BASE_MAX_FILE_SIZE) {
            toastActions.add(
              t('Chat attachments must be {{limit}} or smaller.', {
                limit: KNOWLEDGE_BASE_MAX_FILE_SIZE_LABEL,
              })
            )
            continue
          }

          // In agent mode, skip file type validation (sandbox handles any file type)
          if (!isAgentModeActive && !isSupportedFile(file.name)) {
            const unsupportedType = getUnsupportedFileType(file.name)
            let errorMsg = t('Unsupported file type: {{fileName}}', { fileName: file.name })
            if (unsupportedType === 'iwork') {
              errorMsg = t('iWork files (Pages, Keynote) are not supported. Please export to PDF or Office format.')
            } else if (unsupportedType === 'audio') {
              errorMsg = t('Audio files are not supported')
            } else if (unsupportedType === 'video') {
              errorMsg = t('Video files are not supported')
            } else if (unsupportedType === 'binary') {
              errorMsg = t('Binary/executable files are not supported')
            } else if (unsupportedType === 'archive') {
              errorMsg = t('Archive files are not supported. Please extract and upload individual files.')
            } else if (unsupportedType === 'image') {
              errorMsg = t('Advanced image formats are not supported. Please convert to JPG or PNG.')
            }
            toastActions.add(errorMsg)
            continue
          }

          // 已存在的文件视为重复（不占新增名额），新文件超过上限时直接跳过：保留最先添加的前 20 个
          const isDuplicate = (preConstructedMessageRef.current.attachments || []).some(
            (f) => StorageKeyGenerator.fileUniqKey(f) === StorageKeyGenerator.fileUniqKey(file)
          )
          if (!isDuplicate && attachmentCount >= MAX_ATTACHMENTS) {
            droppedAttachments++
            continue
          }

          setPreConstructedMessage((prev) => {
            const draftMessageId = prev.draftMessageId || draftMessageIdRef.current || uuidv4()
            draftMessageIdRef.current = draftMessageId
            const newAttachments = prev.attachments.find(
              (f) => StorageKeyGenerator.fileUniqKey(f) === StorageKeyGenerator.fileUniqKey(file)
            )
              ? prev.attachments
              : [...(prev.attachments || []), file].slice(0, MAX_ATTACHMENTS) // 保留最先添加的前 20 个

            // 只预处理实际保留下来的文件（findIndex 返回 -1 表示已被裁剪，跳过，避免残留状态阻塞发送）
            const fileIndex = newAttachments.findIndex(
              (f) => f.name === file.name && f.lastModified === file.lastModified
            )
            if (fileIndex >= 0 && fileIndex < MAX_ATTACHMENTS) {
              const preprocessPromise = startFilePreprocessing(file, options)
              return {
                ...storeFilePromise(markFileProcessing({ ...prev, draftMessageId }, file), file, preprocessPromise),
                attachments: newAttachments,
              }
            }

            return {
              ...prev,
              draftMessageId,
              attachments: newAttachments,
            }
          })
          if (!isDuplicate) {
            attachmentCount++
          }
        }
      }

      if (droppedImages > 0) {
        toastActions.add(
          t('You can attach up to {{limit}} images. The extra images were skipped.', { limit: MAX_IMAGES })
        )
      }
      if (droppedAttachments > 0) {
        toastActions.add(
          t('You can attach up to {{limit}} files. The extra files were skipped.', { limit: MAX_ATTACHMENTS })
        )
      }
    }

    const fallbackAttachOrReject = async (
      acceptedFiles: File[],
      rejectedFiles: File[],
      options: InsertFilesOptions
    ) => {
      if (acceptedFiles.length > 0) await attachFilesDirectly(acceptedFiles, options)
      if (rejectedFiles.length > 0) {
        const rejectedNames = rejectedFiles.map((file) => file.name).join(', ')
        toastActions.add(t('Unsupported file type: {{fileName}}', { fileName: rejectedNames }))
      }
    }

    const canAttachNormallyInMode = (file: File): boolean => {
      if (file.type.startsWith('image/')) return true
      if (isAgentModeActive) {
        return platform.type === 'mobile' ? isLocalWorkAttachment(file.name) : true
      }
      return isSupportedFile(file.name)
    }

    const inspectAndInsertFiles = async (
      acceptedFiles: File[],
      rejectedFiles: File[] = [],
      options: InsertFilesOptions = {}
    ) => {
      if (sessionType === 'picture' || options.source === 'pasted-text') {
        await fallbackAttachOrReject(acceptedFiles, rejectedFiles, options)
        return
      }
      const entries = [
        ...acceptedFiles.map((file) => ({
          file,
          canAttachNormally: canAttachNormallyInMode(file),
        })),
        ...rejectedFiles.map((file) => ({ file, canAttachNormally: false })),
      ]
      if (entries.length === 0) return

      const hasCandidate = entries.some((entry) => isChatExportCandidateFile(entry.file))
      if (!hasCandidate) {
        await fallbackAttachOrReject(acceptedFiles, rejectedFiles, options)
        return
      }

      const controller = new AbortController()
      exportDetectControllersRef.current.add(controller)
      const progressToast = toastActions.add(t('Checking file…'), null)
      let partitioned: Awaited<ReturnType<typeof partitionChatExportFiles>>
      try {
        partitioned = await partitionChatExportFiles(entries, { signal: controller.signal })
      } catch {
        if (controller.signal.aborted) return
        await fallbackAttachOrReject(acceptedFiles, rejectedFiles, options)
        return
      } finally {
        toastActions.remove(progressToast)
        exportDetectControllersRef.current.delete(controller)
      }
      if (controller.signal.aborted) return

      const acceptedSet = new Set(acceptedFiles)
      const directFiles = [
        ...partitioned.normalFiles,
        ...partitioned.rejectedFiles.filter((file) => acceptedSet.has(file)),
      ]
      const droppedRejections = partitioned.rejectedFiles.filter((file) => !acceptedSet.has(file))

      await fallbackAttachOrReject(directFiles, droppedRejections, options)
      if (partitioned.batches.length > 0) {
        setChatExportPromptQueue((prev) => [...prev, ...partitioned.batches])
      }
    }

    const insertFiles = async (files: File[], options: InsertFilesOptions = {}) => {
      await inspectAndInsertFiles(files, [], options)
    }
    insertFilesRef.current = insertFiles

    const onFileInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
      if (!event.target.files) {
        return
      }
      insertFiles(Array.from(event.target.files))
      event.target.value = ''
      dom.focusMessageInput()
    }

    const onImageUploadClick = () => {
      pictureInputRef.current?.click()
    }
    const onFileUploadClick = () => {
      fileInputRef.current?.click()
    }
    const onAudioTranscriptionClick = () => {
      audioInputRef.current?.click()
    }
    const onAudioTranscriptionChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
      const [file] = Array.from(event.currentTarget.files ?? [])
      event.currentTarget.value = ''
      if (!file || !speechToText?.enabled || transcribingAudio || platform.type === 'mobile') return
      if (!speechToText.baseUrl.trim() || !speechToText.model.trim()) {
        toastActions.add(t('Configure a speech-to-text service before transcribing audio.'))
        return
      }

      setTranscribingAudio(true)
      try {
        const text = await transcribeOpenAICompatibleAudio(speechToText, file)
        // The user may have switched chats during the request. Keep the draft that opened the picker.
        updateMessageDraft(draftKey, (value) => `${value}${value.trim() ? '\n\n' : ''}${text}`)
      } catch (error) {
        toastActions.add(error instanceof Error ? error.message : t('Audio transcription failed'))
      } finally {
        setTranscribingAudio(false)
      }
    }

    const onImageDeleteClick = async (picKey: string) => {
      setPreConstructedMessage((prev) => ({
        ...prev,
        pictureKeys: (prev.pictureKeys || []).filter((k) => k !== picKey),
      }))
      // 不删除图片数据，因为可能在其他地方引用，比如通过上下键盘的历史消息快捷输入、发送的消息中引用
      // await storage.delBlob(picKey)
    }

    const onPaste = useCallback(
      (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
        if (sessionType === 'picture') {
          return
        }

        if (event.clipboardData?.items) {
          // 对于 Doc/PPT/XLS 等文件中的内容，粘贴时一般会有 4 个 items，分别是 text 文本、html、某格式和图片
          // 因为 getAsString 为异步操作，无法根据 items 中的内容来定制不同的粘贴行为，因此这里选择了最简单的做法：
          // 保持默认的粘贴行为，这时候会粘贴从文档中复制的文本和图片。我认为应该保留图片，因为文档中的表格、图表等图片信息也很重要，很难通过文本格式来表述。
          // 仅在只粘贴图片或文件时阻止默认行为，防止插入文件或图片的名字
          let hasText = false
          // Capture pre-paste text before async getAsString callback runs (browser will have inserted pasted text by then)
          const prePasteText = latestInputRef.current
          for (let i = 0; i < event.clipboardData.items.length; i++) {
            const item = event.clipboardData.items[i]
            if (item.kind === 'file') {
              // Insert files and images
              const file = item.getAsFile()
              if (file) {
                insertFilesRef.current([file])
              }
              continue
            }
            hasText = true
            if (item.kind === 'string' && item.type === 'text/plain') {
              item.getAsString((text) => {
                const raw = text.trim()
                if (pasteLongTextAsAFile && raw.length > 3000) {
                  const file = new File([text], `pasted_text_${Date.now()}.txt`, {
                    type: 'text/plain',
                  })
                  insertFilesRef.current([file], { source: 'pasted-text' })
                  messageInputFieldRef.current?.setValue(prePasteText) // 删除掉默认粘贴进去的长文本
                }
              })
            }
          }
          // 如果没有任何文本，则说明只是复制了图片或文件。这里阻止默认行为，防止插入文件或图片的名字
          if (!hasText) {
            event.preventDefault()
          }
        }
      },
      [sessionType, pasteLongTextAsAFile]
    )

    // 拖拽上传
    const { getRootProps, getInputProps } = useDropzone({
      onDrop: (acceptedFiles: File[], fileRejections) => {
        void inspectAndInsertFiles(
          acceptedFiles,
          fileRejections.map((r) => r.file as File)
        )
      },
      // In agent mode, accept all file types; otherwise restrict to supported formats
      accept: isAgentModeActive ? undefined : getFileAcceptConfig(),
      noClick: true,
      noKeyboard: true,
    })

    // 引用消息
    const quote = useUIStore((state) => state.quote)
    const setQuote = useUIStore((state) => state.setQuote)
    // const [quote, setQuote] = useUIStore(state => [state]) useAtom(atoms.quoteAtom)
    // biome-ignore lint/correctness/useExhaustiveDependencies: todo
    useEffect(() => {
      if (quote !== '') {
        // TODO: 支持引用消息中的图片
        // TODO: 支持引用消息中的文件
        setQuote('')
        messageInputFieldRef.current?.setValue((val) => {
          const newValue = !val
            ? quote
            : val + '\n'.repeat(Math.max(0, 2 - (val.match(/(\n)+$/)?.[0].length || 0))) + quote
          return newValue
        })
        // setPreviousMessageQuickInputMark('')
        dom.focusMessageInput()
        dom.setMessageInputCursorToEnd()
      }
    }, [quote])

    const handleKnowledgeBaseToggle = useCallback(
      (kb: KnowledgeBase) => {
        const wasSelected = knowledgeBases.some((item) => item.id === kb.id)
        toggleKnowledgeBase(pick(kb, 'id', 'name'))
        trackEvent(wasSelected ? 'knowledge_base_disabled' : 'knowledge_base_enabled')
      },
      [knowledgeBases, toggleKnowledgeBase]
    )

    const handleKnowledgeBaseClear = useCallback(() => {
      if (knowledgeBases.length > 0) {
        clearKnowledgeBases()
        trackEvent('knowledge_base_disabled')
      }
    }, [clearKnowledgeBases, knowledgeBases.length])

    // Show deprecated notice for legacy picture sessions
    if (sessionType === 'picture') {
      return (
        <Box
          pt={0}
          pb={isSmallScreen ? 'md' : 'sm'}
          id={dom.InputBoxID}
          className={paddedContentColumnClassName(widthFull)}
        >
          <Stack
            className="rounded-lg border border-solid border-chatbox-border-primary bg-chatbox-background-primary shadow-sm"
            gap="xs"
            p="md"
            align="center"
          >
            <Text size="sm" c="chatbox-tertiary" ta="center">
              {t('This image session is read-only. Please use the new Image Creator for image generation.')}
            </Text>
            <Button variant="light" size="xs" onClick={() => navigate({ to: '/image-creator' })}>
              {t('Go to Image Creator')}
            </Button>
          </Stack>
        </Box>
      )
    }

    return (
      <Box
        pt={0}
        pb={compact ? 'xs' : isSmallScreen ? 'md' : 'sm'}
        id={dom.InputBoxID}
        className="overflow-visible"
        {...getRootProps()}
      >
        <input className="hidden" {...getInputProps()} />
        <Stack className={cn('overflow-visible', paddedContentColumnClassName(widthFull))} gap="xs">
          {currentSessionId && <CompactionStatus sessionId={currentSessionId} />}
          {!isNewSession && headerRead && (
            <WebSearchUnavailableBanner
              sessionId={headerRead.header.id}
              errorCount={headerRead.summary.webSearchSignInErrorCount}
              latestHasError={controls.data?.latestMessageHasWebSearchSignInError}
            />
          )}
          {currentSessionId && !isNewSession && <QueuedMessagesBar sessionId={currentSessionId} />}
          {currentSession && !isNewSession && (
            <ErrorBoundary name="pending-action-bar">
              <PendingActionBar
                sessionId={currentSession.id}
                activeThreadId={headerRead?.activeThreadId ?? ''}
                messageIds={controls.data?.pausedMessageIds ?? []}
              />
            </ErrorBoundary>
          )}
          <Box
            ref={skillMenuAnchorRef}
            className={cn(
              // min-h + justify-between 必须同层，桌面空输入时工具栏贴底
              INPUT_SURFACE_CLASS_NAME,
              !isSmallScreen && !compact && INPUT_SURFACE_MIN_HEIGHT_CLASS_NAME,
              // Kept mounted while a pause takes over the slot so the draft,
              // attachments and autosized height survive the swap.
              pauseTakeover && 'hidden'
            )}
            style={INPUT_SURFACE_STYLE}
          >
            {/*
              skill 列表：Portal + Floating UI autoUpdate
              - 不撑高 InputBox；逃出 overflow-hidden
              - 持续跟随 anchor（含双向 resize / 纯 position 过渡）
              - size middleware 按可用高度限 maxHeight
            */}
            {skillMenuOpen &&
              createPortal(
                <Box
                  ref={skillMenuFloatingRef}
                  role="listbox"
                  data-native-view-overlay=""
                  className={SKILL_MENU_SURFACE_CLASS_NAME}
                  style={{ position: 'fixed', top: 0, left: 0 }}
                >
                  {matchingInputSkills.map((skill, index) => (
                    <UnstyledButton
                      key={skill.name}
                      className={cn(
                        'flex w-full items-start gap-2 px-2 py-1.5 text-left transition-colors',
                        index === skillCommandSelectedIndex
                          ? 'bg-chatbox-background-tertiary'
                          : 'hover:bg-chatbox-background-tertiary'
                      )}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => insertSkillCommand(skill.name)}
                    >
                      <IconWand
                        size={14}
                        strokeWidth={1.8}
                        className="mt-0.5 shrink-0 text-[var(--chatbox-tint-secondary)]"
                      />
                      <Stack gap={1} className="min-w-0 flex-1">
                        <Text size="sm" truncate c="chatbox-primary">
                          /{skill.name}
                        </Text>
                        {skill.description && (
                          <Text size="xs" c="chatbox-secondary" lineClamp={1}>
                            {skill.description}
                          </Text>
                        )}
                      </Stack>
                    </UnstyledButton>
                  ))}
                </Box>,
                document.body
              )}

            {/* Work Mode status row: approval policy + working directories, always visible
                above the input with their own in-place menus (mirrors the mode panel). */}
            {platform.isDesktopLike && agentModeUIState.isActive && (
              <WorkModeStatusRow
                sessionId={currentSessionId || 'new'}
                providerId={model?.provider}
                modelId={model?.modelId}
              />
            )}

            {stopGenerationStatus === 'failed' && !voiceTakeover && (
              <Flex
                role="alert"
                align="center"
                justify="space-between"
                gap="sm"
                className="rounded-md bg-chatbox-background-error-secondary px-2 py-1"
              >
                <Text size="xs" c="chatbox-error" fw={500}>
                  {t('The response could not be stopped safely. Retry to finish saving it.')}
                </Text>
                <Button variant="subtle" color="chatbox-error" size="compact-xs" onClick={onStopGenerating}>
                  {t('Retry')}
                </Button>
              </Flex>
            )}

            {voiceTakeover ? (
              <MobileVoiceInputPanel
                voice={voice}
                draft={latestInputRef.current}
                hasDraft={Boolean(hasTextContent || attachments?.length || pictureKeys?.length)}
                onSend={handleSendButtonClick}
              />
            ) : (
              VOICE_INPUT_PLATFORMS.has(platform.type) && <VoiceInputPanel voice={voice} />
            )}

            {/* Input Row */}
            <Flex align="flex-end" gap={4} display={voiceTakeover ? 'none' : undefined}>
              <MessageInputField
                ref={messageInputFieldRef}
                draftKey={draftKey}
                viewportHeight={viewportHeight}
                isReadOnly={inputReadOnly}
                placeholder={
                  composerPlaceholder.kind === 'locked'
                    ? getSessionLockNotice(composerPlaceholder.reason, t)
                    : composerPlaceholder.kind === 'queue'
                      ? t('Type a message, press Enter to queue it') || ''
                      : t('Type your question here...') || ''
                }
                ariaLabel={t('Type your question here...') || ''}
                autoFocus={!isSmallScreen}
                onValueChange={onMessageInputValueChange}
                onUserInput={onUserInput}
                onKeyDown={onKeyDown}
                onPaste={onPaste}
              />

              {VOICE_INPUT_PLATFORMS.has(platform.type) && voiceOffered && (
                <VoiceInputButton voice={voice} disabled={inputReadOnly} />
              )}

              <Tooltip
                // `n` rather than `count`, so i18next does not engage plural resolution for a
                // label that is only ever shown for more than one reply.
                label={submitControlLabel}
                disabled={submitControl === 'send'}
                withArrow
              >
                <ActionIcon
                  aria-label={submitControlLabel}
                  data-testid={
                    submitControl === 'stop'
                      ? TestId.chat.stop
                      : submitControl === 'queue'
                        ? TestId.chat.queuedMessageEnqueue
                        : TestId.chat.send
                  }
                  disabled={stopGenerationStatus === 'stopping' || (submitBlocked && !showingStopControl)}
                  size={32}
                  variant="filled"
                  color={showingStopControl ? 'dark' : 'chatbox-brand'}
                  radius="xl"
                  onClick={showingStopControl ? onStopGenerating : handleSendButtonClick}
                  className={cn('shrink-0 mb-1', !showingStopControl && submitBlocked && SEND_BUTTON_BLOCKED_CLASS)}
                >
                  {showingStopControl ? (
                    stopGenerationStatus === 'stopping' ? (
                      <Loader size={16} color="white" />
                    ) : (
                      <ScalableIcon icon={IconPlayerStopFilled} size={16} />
                    )
                  ) : (
                    <ScalableIcon icon={IconArrowUp} size={16} />
                  )}
                </ActionIcon>
              </Tooltip>
            </Flex>

            {(!!pictureKeys.length || !!attachments.length) && (
              <Flex
                align="center"
                wrap="wrap"
                display={voiceTakeover ? 'none' : undefined}
                className="max-h-[30vh] overflow-y-auto"
                onClick={() => dom.focusMessageInput()}
              >
                {showSessionRetrievalToolWarning && (
                  <Flex
                    role="status"
                    aria-live="polite"
                    align="center"
                    gap={8}
                    className={COMPOSER_NOTICE_CLASS_NAME}
                    style={COMPOSER_NOTICE_STYLE}
                  >
                    <Box
                      className="flex items-center justify-center rounded-full shrink-0"
                      style={{
                        width: 20,
                        height: 20,
                        background: 'var(--chatbox-background-secondary)',
                        color: 'var(--chatbox-tint-warning)',
                      }}
                    >
                      <ScalableIcon icon={IconAlertCircle} size={14} />
                    </Box>
                    <Text size="xs" lh={1.35} c="chatbox-warning" className="min-w-0">
                      {t(
                        'This model may not be able to read the uploaded document. Try another model if you want to ask about the file.'
                      )}
                    </Text>
                  </Flex>
                )}
                {hasLargeAttachmentWarning && (
                  <Flex
                    role="status"
                    aria-live="polite"
                    align="center"
                    gap={8}
                    className={COMPOSER_NOTICE_CLASS_NAME}
                    style={COMPOSER_NOTICE_STYLE}
                  >
                    <Box
                      className="flex items-center justify-center rounded-full shrink-0"
                      style={{
                        width: 20,
                        height: 20,
                        background: 'var(--chatbox-background-secondary)',
                        color: 'var(--chatbox-tint-warning)',
                      }}
                    >
                      <ScalableIcon icon={IconAlertCircle} size={14} />
                    </Box>
                    <Text size="xs" lh={1.35} c="chatbox-warning" className="min-w-0">
                      {t(
                        'This attachment is very large and may consume more points. You can send it anyway, or remove it and use a smaller file.'
                      )}
                    </Text>
                  </Flex>
                )}
                {pictureKeys?.map((picKey) => (
                  <ImageMiniCard key={picKey} storageKey={picKey} onDelete={() => onImageDeleteClick(picKey)} />
                ))}
                {attachments?.map((file) => {
                  const fileKey = StorageKeyGenerator.fileUniqKey(file)
                  const status = preConstructedMessage.preprocessingStatus.files[fileKey]
                  const preprocessedFile = preConstructedMessage.preprocessedFiles.find(
                    (f) => StorageKeyGenerator.fileUniqKey(f.file) === fileKey
                  )
                  const effectiveIndexStatus = preprocessedFile?.sessionAttachmentId
                    ? (preprocessedAttachmentIndexStatusMap.get(preprocessedFile.sessionAttachmentId) ??
                      preprocessedFile.sessionAttachmentIndexStatus)
                    : preprocessedFile?.sessionAttachmentIndexStatus
                  const effectiveAttachmentError = preprocessedFile?.sessionAttachmentId
                    ? preprocessedAttachmentErrorMap.has(preprocessedFile.sessionAttachmentId)
                      ? preprocessedAttachmentErrorMap.get(preprocessedFile.sessionAttachmentId)
                      : preprocessedFile?.error
                    : preprocessedFile?.error
                  const attachmentResumable = preprocessedFile?.sessionAttachmentId
                    ? (preprocessedAttachmentResumableMap.get(preprocessedFile.sessionAttachmentId) ??
                      preprocessedFile.sessionAttachmentResumable)
                    : preprocessedFile?.sessionAttachmentResumable
                  const recoveryAction =
                    effectiveIndexStatus === 'failed' && attachmentResumable !== undefined
                      ? attachmentResumable
                        ? 'continue'
                        : 'retry'
                      : undefined
                  const attachmentProgress = preprocessedFile?.sessionAttachmentId
                    ? preprocessedAttachmentProgressMap.get(preprocessedFile.sessionAttachmentId)
                    : undefined
                  const totalChunks =
                    attachmentProgress?.totalChunks ?? preprocessedFile?.sessionAttachmentTotalChunks ?? 0
                  const embeddedChunks =
                    attachmentProgress?.embeddedChunks ?? preprocessedFile?.sessionAttachmentEmbeddedChunks ?? 0
                  const indexingStage =
                    attachmentProgress?.indexingStage ?? preprocessedFile?.sessionAttachmentIndexingStage
                  const progressValue = getSessionAttachmentProgressValue(embeddedChunks, totalChunks)
                  const isSessionAttachmentTakingLong =
                    !!attachmentProgress?.processingStartedAt &&
                    effectiveIndexStatus !== 'ready' &&
                    Date.now() - attachmentProgress.processingStartedAt > 30000
                  const statusText =
                    preprocessedFile?.ragMode === 'session-retrieval' && effectiveIndexStatus === 'failed'
                      ? totalChunks > 0
                        ? `${t('Indexing failed')} · ${embeddedChunks}/${totalChunks} ${t('chunks')}`
                        : t('Indexing failed')
                      : preprocessedFile?.ragMode === 'session-retrieval' && effectiveIndexStatus !== 'ready'
                        ? progressValue !== undefined
                          ? `${isSessionAttachmentTakingLong ? t('Still indexing') : getSessionAttachmentStageLabel(indexingStage, t)} · ${progressValue}%`
                          : isSessionAttachmentTakingLong
                            ? t('Still indexing')
                            : getSessionAttachmentStageLabel(indexingStage, t)
                        : status === 'processing'
                          ? t('Preparing')
                          : undefined
                  return (
                    <FileMiniCard
                      key={fileKey}
                      name={file.name}
                      fileType={file.type}
                      status={
                        effectiveIndexStatus === 'failed' || effectiveAttachmentError
                          ? 'error'
                          : preprocessedFile?.ragMode === 'session-retrieval'
                            ? effectiveIndexStatus === 'ready'
                              ? 'completed'
                              : 'processing'
                            : status
                      }
                      statusText={statusText}
                      parserType={preprocessedFile?.parserType}
                      progressValue={progressValue}
                      isTakingLong={isSessionAttachmentTakingLong}
                      errorMessage={effectiveAttachmentError}
                      recoveryAction={recoveryAction}
                      onRecover={
                        preprocessedFile?.sessionAttachmentId && recoveryAction
                          ? () => recoverPreprocessedAttachment(preprocessedFile.sessionAttachmentId as number)
                          : undefined
                      }
                      recovering={
                        preprocessedFile?.sessionAttachmentId
                          ? recoveringPreprocessedAttachmentIds.includes(preprocessedFile.sessionAttachmentId)
                          : false
                      }
                      onErrorClick={() => {
                        const errorCode = effectiveAttachmentError
                        if (errorCode) {
                          void NiceModal.show('file-parse-error', {
                            errorCode,
                            fileName: file.name,
                          })
                        }
                      }}
                      onPreviewClick={
                        preprocessedFile?.storageKey
                          ? () => {
                              const parserLabel = getParserTypeLabel(preprocessedFile?.parserType, t)
                              void NiceModal.show('content-viewer', {
                                title: `${t('File Content')}: ${file.name}`,
                                storageKey: preprocessedFile.storageKey,
                                metadata: parserLabel ? [{ value: parserLabel }] : undefined,
                              })
                            }
                          : undefined
                      }
                      onDelete={() => {
                        const fileKeysToRemove = new Set([fileKey])
                        // Cancel any ongoing MinerU parsing for this file
                        const filePath = platform.getLocalFilePath(file)
                        fileKeysToRemove.add(StorageKeyGenerator.fileUniqKey(file))
                        for (const key of fileKeysToRemove) {
                          activeFilePreprocessingKeysRef.current.delete(key)
                        }
                        if (filePath && platform.cancelMineruParse) {
                          platform.cancelMineruParse(filePath).catch(() => {
                            // Ignore cancellation errors
                          })
                        }
                        if (platform.isDesktopLike && preprocessedFile?.sessionAttachmentId) {
                          void platform
                            .getSessionAttachmentRagController()
                            .deleteAttachment(preprocessedFile.sessionAttachmentId)
                            .catch(() => {
                              // Ignore cancellation errors
                            })
                        }
                        setPreConstructedMessage((prev) =>
                          cleanupFile(prev, file, { fileKeys: fileKeysToRemove, removeAttachment: true })
                        )
                      }}
                    />
                  )
                })}
              </Flex>
            )}

            {/* Toolbar Row */}
            <Flex
              align="center"
              gap={0}
              className="shrink-0 w-full"
              justify="space-between"
              display={voiceTakeover ? 'none' : undefined}
            >
              {/* Hidden file inputs */}
              <ImageUploadInput
                ref={pictureInputRef}
                onChange={onFileInputChange}
                testId={TestId.chat.attachmentImageInput}
              />
              <input
                data-testid={TestId.chat.attachmentFileInput}
                type="file"
                ref={fileInputRef}
                className="hidden"
                onChange={onFileInputChange}
                multiple
                accept={
                  isAgentModeActive
                    ? platform.type === 'mobile'
                      ? LOCAL_WORK_ATTACHMENT_ACCEPT
                      : undefined
                    : getFileAcceptString()
                }
              />
              <input
                type="file"
                ref={audioInputRef}
                className="hidden"
                accept="audio/*"
                onChange={(event) => void onAudioTranscriptionChange(event)}
              />

              {/* Left Group: Tool Buttons */}
              <Flex align="center" gap={0}>
                <AttachmentMenu
                  onImageUploadClick={onImageUploadClick}
                  onFileUploadClick={onFileUploadClick}
                  onAudioTranscriptionClick={onAudioTranscriptionClick}
                  speechToTextEnabled={Boolean(speechToText?.enabled) && platform.type !== 'mobile'}
                  transcribingAudio={transcribingAudio}
                  t={t}
                />

                <ReasoningControlButton
                  provider={model?.provider}
                  model={reasoningModelInfo}
                  providerOptions={effectiveProviderOptions}
                  iconSize={toolbarIconSize}
                  onChange={(level) => void handleReasoningLevelChange(level)}
                />

                <AgentModeButton
                  sessionId={currentSessionId || 'new'}
                  providerId={model?.provider}
                  modelId={model?.modelId}
                  iconSize={toolbarIconSize}
                  compact={isSmallScreen}
                  modelSupportsAgentMode={model ? modelSupportsAgentMode : true}
                  hasDraftAttachments={attachments.length > 0 || pictureKeys.length > 0}
                  webBrowsingMode={webBrowsingMode}
                  onWebBrowsingChange={(v) => {
                    setWebBrowsingMode(v)
                    dom.focusMessageInput()
                  }}
                  selectedKnowledgeBaseIds={selectedKnowledgeBaseIds}
                  onKnowledgeBaseToggle={handleKnowledgeBaseToggle}
                  onKnowledgeBaseClear={handleKnowledgeBaseClear}
                  onSkillSelect={insertSkillCommand}
                  draftCopilotId={draftCopilotId}
                  draftCopilotName={draftCopilotName}
                />

                {!isSmallScreen &&
                  canCreateThread &&
                  (showRollbackThreadButton ? (
                    <Tooltip label={t('Rollback Thread')} position="top" withArrow>
                      <UnstyledButton
                        data-testid={TestId.chat.rollbackThread}
                        aria-label={t('Rollback Thread')}
                        onClick={rollbackThread}
                        className="flex items-center gap-1 px-2 py-1 rounded-md hover:bg-[var(--chatbox-background-tertiary)] transition-colors"
                      >
                        <IconArrowBackUp
                          size={toolbarIconSize}
                          strokeWidth={1.8}
                          className="text-[var(--chatbox-tint-secondary)]"
                        />
                      </UnstyledButton>
                    </Tooltip>
                  ) : (
                    <Tooltip label={t('New Thread')} position="top" withArrow>
                      <UnstyledButton
                        data-testid={TestId.chat.newThread}
                        aria-label={t('New Thread')}
                        onClick={startNewThread}
                        disabled={!onStartNewThread || threadActionPending}
                        aria-busy={threadActionPending}
                        className="flex items-center gap-1 px-2 py-1 rounded-md hover:bg-[var(--chatbox-background-tertiary)] transition-colors disabled:opacity-50"
                      >
                        {threadActionPending ? (
                          <Loader size={toolbarIconSize} />
                        ) : (
                          <IconFilePencil
                            size={toolbarIconSize}
                            strokeWidth={1.8}
                            className="text-[var(--chatbox-tint-secondary)]"
                          />
                        )}
                      </UnstyledButton>
                    </Tooltip>
                  ))}

                {isSmallScreen ? (
                  <ComposerSettingsMenu
                    canCreateThread={canCreateThread}
                    toolbarIconSize={toolbarIconSize}
                    threadActionPending={threadActionPending}
                    showRollbackThread={showRollbackThreadButton}
                    onStartNewThread={onStartNewThread ? startNewThread : undefined}
                    onRollbackThread={rollbackThread}
                    onClickSessionSettings={onClickSessionSettings}
                  />
                ) : (
                  <Tooltip label={t('Conversation Settings')} position="top" withArrow>
                    <UnstyledButton
                      data-testid={TestId.chat.sessionSettings}
                      aria-label={t('Conversation Settings') || undefined}
                      onClick={onClickSessionSettings}
                      disabled={!onClickSessionSettings}
                      className="flex items-center gap-1 px-2 py-1 rounded-md hover:bg-[var(--chatbox-background-tertiary)] transition-colors disabled:opacity-50"
                    >
                      <IconAdjustmentsHorizontal
                        size={toolbarIconSize}
                        strokeWidth={1.8}
                        className="text-[var(--chatbox-tint-secondary)]"
                      />
                    </UnstyledButton>
                  </Tooltip>
                )}
              </Flex>

              {/* Right Group: Token Count + Model Selector */}
              <Flex align="center" gap={0} className="min-w-0 ml-auto">
                <TokenCountMenu
                  currentInputTokens={currentInputTokens}
                  contextTokens={contextTokens}
                  totalTokens={totalTokens}
                  isCalculating={isCalculating}
                  isCurrentInputApproximate={isCurrentInputApproximate}
                  isTotalApproximate={isTotalApproximate}
                  isContextApproximate={isContextApproximate}
                  isContextCalculating={isContextCalculating}
                  isContextLoading={contextPending}
                  pendingContextMessages={pendingContextMessages}
                  totalContextMessages={messageCount}
                  contextWindow={effectiveContextWindow ?? undefined}
                  currentMessageCount={messageCount}
                  maxContextMessageCount={currentSessionMergedSettings?.maxContextMessageCount}
                  onCompressClick={
                    sessionId && !isNewSession
                      ? () => {
                          void openCompressionModal()
                        }
                      : undefined
                  }
                  autoCompactionEnabled={autoCompactionEnabled}
                  isCompacting={isCompacting}
                  contextWindowKnown={contextWindowKnown}
                  onAutoCompactionChange={sessionId && !isNewSession ? handleAutoCompactionChange : undefined}
                >
                  <Flex
                    data-testid={TestId.chat.contextMenuTrigger}
                    align="center"
                    gap="2"
                    className={`shrink-0 text-xs cursor-pointer hover:text-chatbox-tint-secondary transition-colors px-2 py-1 rounded-md hover:bg-[var(--chatbox-background-tertiary)] ${
                      tokenPercentage && tokenPercentage > 80 ? 'text-chatbox-tint-error' : 'text-chatbox-tint-tertiary'
                    }`}
                  >
                    <ScalableIcon icon={IconArrowUp} size={14} />
                    {isCalculating && <Loader size={10} />}
                    <Text span size="xs" className="whitespace-nowrap" c="inherit">
                      {isTotalApproximate ? '~' : ''}
                      {formatNumber(totalTokens)}
                      {contextPending && ` · ${t('Partial estimate')}`}
                      {tokenPercentage !== null && tokenPercentage > 10 && ` (${tokenPercentage}%)`}
                    </Text>
                  </Flex>
                </TokenCountMenu>

                {/* Model Selector */}
                <Box className="min-w-0 flex-1 justify-end max-w-[200px]">
                  <ModelSelectorV2
                    controllerRef={modelSelectorControllerRef}
                    onSelect={handleSelectModel}
                    selectedProviderId={model?.provider}
                    selectedModelId={model?.modelId}
                    modelDisabledCheck={modelDisabledCheck}
                    pageName={JK_PAGE_NAMES.CHAT_PAGE}
                    position="top-end"
                    transitionProps={{
                      transition: 'fade-up',
                      duration: 200,
                    }}
                  >
                    <UnstyledButton
                      className={cn(
                        'flex min-w-0 max-w-full items-center gap-1 px-2 py-1 rounded-md hover:bg-[var(--chatbox-background-tertiary)] transition-colors',
                        !model && 'animate-pulse bg-chatbox-background-brand-secondary'
                      )}
                    >
                      {!!model && <ModelProviderIcon size={20} modelId={model.modelId} providerId={model.provider} />}
                      <Text
                        size="sm"
                        data-testid={TestId.model.selectorTrigger}
                        className={cn(
                          'min-w-0 flex-1 truncate text-[var(--chatbox-tint-secondary)]',
                          isSmallScreen ? 'max-w-[100px]' : 'max-w-[160px]'
                        )}
                      >
                        {modelSelectorDisplayText}
                      </Text>
                      <IconChevronRight
                        size={14}
                        className="text-[var(--chatbox-tint-tertiary)] rotate-90 flex-shrink-0"
                      />
                    </UnstyledButton>
                  </ModelSelectorV2>
                </Box>
              </Flex>
            </Flex>
          </Box>

          {/* Small screens show the disclaimer only on a new conversation, where the row is free. */}
          {!compact && (!isSmallScreen || isNewSession) && <Disclaimer />}
        </Stack>
        {currentSession && (
          <CompressionModal
            opened={showCompressionModal}
            onClose={() => setShowCompressionModal(false)}
            session={currentSession}
          />
        )}
        <AdaptiveModal
          opened={unreadyAttachmentSubmitPrompt.opened}
          onClose={() => setUnreadyAttachmentSubmitPrompt((prev) => ({ ...prev, opened: false }))}
          title={t('Document is still indexing')}
          centered
          size="sm"
        >
          <Stack gap="sm">
            <Text size="sm" c="dimmed">
              {t(
                '{{count}} document(s) are still being prepared. If you send now, the answer may not use the full document.',
                { count: unreadyAttachmentSubmitPrompt.count }
              )}
            </Text>
            <AdaptiveModal.Actions>
              <Button
                variant="default"
                onClick={() => setUnreadyAttachmentSubmitPrompt((prev) => ({ ...prev, opened: false }))}
              >
                {t('Wait')}
              </Button>
              <Button
                onClick={() => {
                  setUnreadyAttachmentSubmitPrompt((prev) => ({ ...prev, opened: false }))
                  void handleSubmit(true, {
                    allowUnreadySessionAttachments: true,
                  })
                }}
              >
                {t('Send anyway')}
              </Button>
            </AdaptiveModal.Actions>
          </Stack>
        </AdaptiveModal>

        <ChatExportImportModal
          batch={chatExportPromptQueue[0] ?? null}
          onImportComplete={(importedSessionId) => {
            pendingImportedSessionIdRef.current ??= importedSessionId
          }}
          onClose={() => {
            setChatExportPromptQueue((prev) => {
              const remaining = prev.slice(1)
              if (remaining.length === 0 && pendingImportedSessionIdRef.current) {
                const targetSessionId = pendingImportedSessionIdRef.current
                pendingImportedSessionIdRef.current = null
                queueMicrotask(() => switchCurrentSession(targetSessionId))
              }
              return remaining
            })
          }}
          onClearQueue={() => {
            pendingImportedSessionIdRef.current = null
            setChatExportPromptQueue([])
          }}
          onAttachNormally={(files) => {
            void attachFilesDirectly(files)
          }}
        />
      </Box>
    )
  }
)

// Reusable attachment menu component with lightweight style
const AttachmentMenu: React.FC<{
  onImageUploadClick: () => void
  onFileUploadClick: () => void
  onAudioTranscriptionClick: () => void
  speechToTextEnabled: boolean
  transcribingAudio: boolean
  t: (key: string) => string
}> = ({
  onImageUploadClick,
  onFileUploadClick,
  onAudioTranscriptionClick,
  speechToTextEnabled,
  transcribingAudio,
  t,
}) => {
  const isSmallScreen = useIsSmallScreen()
  const toolbarIconSize = isSmallScreen ? 22 : 18
  return (
    <Menu
      shadow="md"
      trigger={isSmallScreen ? 'click' : 'hover'}
      position="top-start"
      openDelay={100}
      closeDelay={100}
      keepMounted
      transitionProps={{
        transition: 'pop',
        duration: 200,
      }}
    >
      <Menu.Target>
        <UnstyledButton
          data-testid={TestId.chat.attachmentMenuTrigger}
          className="flex items-center gap-1 px-2 py-1 rounded-md hover:bg-[var(--chatbox-background-tertiary)] transition-colors"
        >
          <IconCirclePlus size={toolbarIconSize} strokeWidth={1.8} className="text-[var(--chatbox-tint-secondary)]" />
        </UnstyledButton>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item
          data-testid={TestId.chat.attachmentSelectImage}
          leftSection={<IconPhoto size={16} />}
          onClick={onImageUploadClick}
        >
          {t('Attach Image')}
        </Menu.Item>
        <Menu.Item
          data-testid={TestId.chat.attachmentSelectFile}
          leftSection={<IconFolder size={16} />}
          onClick={onFileUploadClick}
        >
          {t('Select File')}
        </Menu.Item>
        {speechToTextEnabled && (
          <Menu.Item
            leftSection={<IconFileMusic size={16} />}
            onClick={onAudioTranscriptionClick}
            disabled={transcribingAudio}
          >
            {transcribingAudio ? t('Loading...') : t('Transcribe audio file')}
          </Menu.Item>
        )}
      </Menu.Dropdown>
    </Menu>
  )
}

// Memoize the InputBox component to prevent unnecessary re-renders during streaming
export default memo(InputBox)
