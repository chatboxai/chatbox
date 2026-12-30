import { findLastRetryableToolCallPart } from '@chatbox/core/generation'
import {
  EMPTY_KB_CITATIONS,
  extractKbCitationsFromMessage,
  type KbCitationSnapshot,
  stripKbCitationLinks,
} from '@chatbox/core/knowledge-base/citations'
import type { MessageRemovalScope } from '@chatbox/core/ports'
import {
  getSessionActionGate,
  IDLE_SESSION_LOCK_STATE,
  isGenerationLocked,
  type SessionActionBlockReason,
  type SessionLockState,
  shouldShowConcurrentReplyStop,
} from '@chatbox/core/session/action-gates'
import { isCancellableGeneratingAssistantMessage } from '@chatbox/core/session/generation-state'
import { getMessageFinishTip } from '@chatbox/core/session/message-finish-tip'
import { canCompactUpToMessage, clipMessageMenuPreview } from '@chatbox/core/session/message-menu'
import {
  isActionAvailableInMode,
  type SessionMode,
  shouldRestrictMessageEditToLastOutput,
} from '@chatbox/core/session/mode-policy'
import type { PromptCacheDeleteTarget } from '@chatbox/core/session/prompt-cache-policy'
import { selectIsSignedIn } from '@chatbox/react/stores'
import NiceModal from '@ebay/nice-modal-react'
import { ActionIcon, type ActionIconProps, Anchor, Button, Flex, Loader, Modal, Stack, Text } from '@mantine/core'
import { Box, Grid, useTheme } from '@mui/material'
import { AutomationStateAttr, TestId } from '@shared/automation/testids'
import { getAcceptedImageBackgroundTaskResult } from '@shared/image-background-task-result'
import { getProviderDisplayName } from '@shared/providers'
import type {
  Message,
  MessageBackgroundTask,
  MessageRating,
  MessageTextPart,
  MessageToolCallPart,
  SessionType,
} from '@shared/types'
import { getMessageText } from '@shared/utils/message'
import {
  IconArrowDown,
  IconArrowUp,
  IconChevronDown,
  IconClockHour3,
  IconCode,
  IconCopy,
  IconDotsVertical,
  IconFileZip,
  IconInfoCircle,
  IconLoader2,
  IconMessageReport,
  IconPencil,
  IconPhotoPlus,
  IconPlayerStopFilled,
  type IconProps,
  IconQuoteFilled,
  IconReload,
  IconRobot,
  IconThumbDown,
  IconThumbDownFilled,
  IconThumbUp,
  IconThumbUpFilled,
  IconTrash,
} from '@tabler/icons-react'
import clsx from 'clsx'
import type React from 'react'
import {
  type FC,
  forwardRef,
  lazy,
  type MouseEventHandler,
  memo,
  Suspense,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { trackAgentModeSuggestionAction } from '@/analytics/agent-mode'
import { trackJkClickEvent } from '@/analytics/jk'
import { JK_EVENTS, JK_PAGE_NAMES } from '@/analytics/jk-events'
import { rendererApplication } from '@/app/renderer-application'
import Markdown from '@/components/Markdown'
import StreamingTextFade from '@/components/StreamingTextFade'
import { AppTooltip as Tooltip1 } from '@/components/ui/tooltip'
import { useMessageGenerationStop } from '@/hooks/useGenerationStop'
import { useIsSmallScreen } from '@/hooks/useScreenChange'
import { formatElapsedTime } from '@/hooks/useThinkingTimer'
import { cn } from '@/lib/utils'
import type { DeleteMessageScopeResult } from '@/modals/DeleteMessageScope'
import { navigateToSettings } from '@/modals/settings-navigation'
import { copyToClipboard } from '@/packages/navigator'
import { countWord } from '@/packages/word-count'
import { useAuthInfoStore } from '@/stores/authInfoStore'
import { lockSessionAgentMode, setSessionAgentMode } from '@/stores/session/agent-mode'
import { useSettingsStore } from '@/stores/settingsStore'
import { uiStore, useUIStore } from '@/stores/uiStore'
import { prepareTranscriptBranchCreation } from '@/utils/prepare-transcript-branch-creation'
import { DeepSeekInfo } from './DeepSeekInfo'
import '../../static/Block.css'
import { GLASS_FILL_CLASS, GLASS_SURFACE_CLASS } from '@/lib/glass-surface'
import { generate, regenerateInNewFork, retryFromLastToolCallAfterApiError } from '@/stores/session/generation'
import { taskActions } from '@/packages/scheduled-tasks/references'
import platform from '@/platform'
import { modifyMessage, removeMessage } from '@/stores/session/messages'
import * as toastActions from '@/stores/toastActions'
import { confirmPromptCacheBreakingAction, isPromptCacheBreakConfirmDismissed } from '@/utils/prompt-cache-confirm'
import { getSessionLockNotice, notifySessionLockBlocked } from '@/utils/session-lock-copy'
import ActionMenu, { type ActionMenuItemProps } from '../ActionMenu'
import { AssistantAvatar, SystemAvatar, UserAvatar } from '../common/Avatar'
import { CompressionModal } from '../common/CompressionModal'
import { ICON_SIZE, ICON_STROKE_WIDTH } from '../common/IconButton'
import { ScalableIcon } from '../common/ScalableIcon'
import Loading from '../icons/Loading'
import { ReasoningContentUI, StepTimelineUI } from '../message-parts/StepTimelineUI'
import { MessageArtifactsUI, ToolCallPartUI } from '../message-parts/ToolCallPartUI'
import { MessageAttachmentGrid } from './MessageAttachmentGrid'
import MessageErrTips from './MessageErrTips'
import MessageStatuses, { PreparingToolCallStatus } from './MessageLoading'
import { getMessageActionVisibilityClass, type MessageButtonGroup } from './message-action-state'
import { resolveRequestId } from './message-error-presentation'
import { formatMessageTimestamp, getMessageHeader, getMessageHeaderTitle } from './message-header'
import {
  getConversationContentClassName,
  getConversationRowLayout,
  getForkControlsInset,
  isErrorOnlyMessage,
  isUserMessageOnRight,
} from './message-layout'
import { getMessagePreviewText } from './message-navigation-utils'
import { getMessageRoleClass } from './message-role-class'
import { createCollapsedDisplayGroups, createMessageTimelineLayout } from './message-timeline'
import { getMessageTokenDisplay } from './message-token-display'
import { PictureGallery } from './PictureGallery'
import { useProcessTimelineCollapse } from './useProcessTimelineCollapse'
import { useReplyBelowAction } from './useReplyBelowAction'
import { useSingleFlightAction } from './useSingleFlightAction'

const ScheduledTaskCard = lazy(() => import('./ScheduledTaskCard'))

const useIsGenerationRuntimeActive = (sessionId: string, messageId: string) =>
  rendererApplication.generationHooks.useIsActive(sessionId, messageId)

// Collapsed messages render as a single `truncate` line; this bound only keeps
// huge prompts out of that line's layout — the CSS ellipsis marks the cut.
const COLLAPSED_PREVIEW_MAX_LENGTH = 600

// Resolve direction per paragraph, not on the entire timeline (which also contains tool UI).
const MARKDOWN_TEXT_CLASS =
  'w-full [&_:is(p,li,h1,h2,h3,h4,h5,h6)]:text-start [&_:is(p,li,h1,h2,h3,h4,h5,h6)]:[unicode-bidi:plaintext]'
const PLAIN_TEXT_CLASS =
  'w-full break-words [overflow-wrap:anywhere] whitespace-pre-line text-start [unicode-bidi:plaintext]'

const THUMB_GLYPH_SCALE = 0.8
const THUMB_UP_TRANSFORM = `translate(-0.7 -1.9) scale(${THUMB_GLYPH_SCALE})`
const THUMB_DOWN_TRANSFORM = `translate(24.7 6.4) scale(${-THUMB_GLYPH_SCALE} ${THUMB_GLYPH_SCALE})`

const IconThumbUpDown = forwardRef<SVGSVGElement, IconProps>(
  ({ size = 24, stroke = 2, strokeWidth = stroke, ...others }, ref) => {
    const maskId = `thumb-up-down-${useId().replace(/:/g, '')}`
    const glyphStrokeWidth = Number(strokeWidth) / THUMB_GLYPH_SCALE
    return (
      <svg ref={ref} width={size} height={size} viewBox="0 0 24 24" {...others}>
        <mask id={maskId}>
          <rect width={24} height={24} fill="white" />
          <g transform={THUMB_UP_TRANSFORM}>
            <IconThumbUp strokeWidth={glyphStrokeWidth * 2} color="black" fill="black" />
          </g>
        </mask>
        <g mask={`url(#${maskId})`}>
          <g transform={THUMB_DOWN_TRANSFORM}>
            <IconThumbDown strokeWidth={glyphStrokeWidth} />
          </g>
        </g>
        <g transform={THUMB_UP_TRANSFORM}>
          <IconThumbUp strokeWidth={glyphStrokeWidth} />
        </g>
      </svg>
    )
  }
)

// Reset an assistant message back to a clean generating state, reusing the same
// message slot (e.g. when acting on an agent-mode suggestion callout).
function resetMessageForAgentModeResponse(msg: Message): Message {
  return {
    ...msg,
    generating: true,
    contentParts: [],
    errorCode: undefined,
    error: undefined,
    errorExtra: undefined,
    status: [],
    finishReason: undefined,
  }
}

interface Props {
  id?: string
  sessionId: string
  sessionType: SessionType
  msg: Message
  highlighted?: boolean
  className?: string
  collapseThreshold?: number // 文本长度阀值, 超过这个长度则会被折叠
  buttonGroup?: MessageButtonGroup // 按钮组显示策略, auto: 只在 hover 时显示; always: 总是显示; none: 不显示
  sessionLocks?: SessionLockState
  /**
   * Resolved once by the list container and passed down (never subscribe
   * per-row — selectors would re-run on every streaming chunk). Work mode
   * hides structural surgery entries: Reply Again Below, assistant/system
   * edit (see @chatbox/core session/mode-policy).
   */
  sessionMode?: SessionMode
  /** Resolve prompt-cache delete policy when the action menu opens. */
  shouldConfirmPromptCacheDelete?: (messageId: string, target: PromptCacheDeleteTarget) => boolean | Promise<boolean>
  readOnly?: boolean
  allowGeneratingStop?: boolean
  small?: boolean
  assistantAvatarKey?: string
  sessionPicUrl?: string
  /** Assistant name set for the chat or taken from its copilot; it replaces the provider as the bold name in the header row. */
  assistantName?: string
  /** Fork controls of the branch this message heads, shown above the message and aligned with its content. */
  forkSwitcher?: React.ReactNode
  /** The message follows every summary of the active conversation, so it can take a new compaction point. */
  compactHereAvailable?: boolean
  atForkPoint?: boolean
  kbCitations?: ReadonlyMap<string, KbCitationSnapshot>
}

const BackgroundTaskNotificationUI: FC<{ task: MessageBackgroundTask; className?: string }> = ({ task, className }) => {
  const { t } = useTranslation()
  const failed = task.status === 'failed'
  return (
    <Box className={cn('w-full px-2 py-1.5', className)} role="status">
      <Flex justify="center">
        <Flex
          align="center"
          gap={6}
          px="sm"
          py={5}
          className="max-w-full rounded-full bg-chatbox-background-gray-secondary"
        >
          <ScalableIcon
            icon={failed ? IconInfoCircle : IconPhotoPlus}
            size={14}
            className={failed ? 'text-chatbox-tint-error' : 'text-chatbox-tint-success'}
          />
          <Text size="xs" c={failed ? 'chatbox-error' : 'chatbox-secondary'} fw={500} truncate="end">
            {failed ? t('Image generation failed') : t('Image generated')}
          </Text>
          <Text size="xs" c="chatbox-tertiary" className="shrink-0 tabular-nums">
            · {t('Waited {{time}}', { time: formatElapsedTime(task.elapsedMs) })}
          </Text>
        </Flex>
      </Flex>
    </Box>
  )
}

const _Message: FC<Props> = (props) => {
  const {
    sessionId,
    msg,
    highlighted,
    className: customClassName,
    collapseThreshold,
    buttonGroup = 'auto',
    sessionLocks = IDLE_SESSION_LOCK_STATE,
    sessionMode = 'chat',
    shouldConfirmPromptCacheDelete,
    readOnly = false,
    allowGeneratingStop = false,
    small,
    assistantAvatarKey,
    sessionPicUrl,
    assistantName,
    forkSwitcher,
    compactHereAvailable = false,
    atForkPoint = false,
  } = props

  const { t } = useTranslation()
  const theme = useTheme()
  const isSmallScreen = useIsSmallScreen()
  const userAvatarKey = useSettingsStore((state) => state.userAvatarKey)
  const showMessageTimestamp = useSettingsStore((state) => state.showMessageTimestamp)
  const showModelName = useSettingsStore((state) => state.showModelName)
  const customProviders = useSettingsStore((state) => state.customProviders)
  const showWordCount = useSettingsStore((state) => state.showWordCount)
  const showTokenUsed = useSettingsStore((state) => state.showTokenUsed)
  const showFirstTokenLatency = useSettingsStore((state) => state.showFirstTokenLatency)
  const enableMarkdownRendering = useSettingsStore((state) => state.enableMarkdownRendering)
  const enableLaTeXRendering = useSettingsStore((state) => state.enableLaTeXRendering)
  const enableMermaidRendering = useSettingsStore((state) => state.enableMermaidRendering)
  const showAvatar = useSettingsStore((state) => state.showAvatar)
  const messageLayout = useSettingsStore((state) => state.messageLayout)
  const generationRuntimeActive = useIsGenerationRuntimeActive(sessionId, msg.id)

  const isBubbleLayout = messageLayout === 'bubble'
  const header = useMemo(
    () =>
      getMessageHeader(msg, {
        assistantName,
        fallbackLabel: t('Assistant'),
        showModelName: showModelName ?? true,
        showTime: Boolean(showMessageTimestamp),
        lookupProviderName: (providerId) => getProviderDisplayName(providerId, customProviders),
      }),
    [msg, assistantName, t, showModelName, showMessageTimestamp, customProviders]
  )

  const [retryChoiceOpened, setRetryChoiceOpened] = useState(false)

  const contentLength = useMemo(() => {
    return getMessageText(msg).length
  }, [msg])

  const needCollapse =
    collapseThreshold &&
    props.sessionType !== 'picture' && // 绘图会话不折叠
    contentLength > collapseThreshold &&
    contentLength - collapseThreshold > 50 // 只有折叠有明显效果才折叠，为了更好的用户体验
  const [isCollapsed, setIsCollapsed] = useState(needCollapse)

  const ref = useRef<HTMLDivElement>(null)

  const setQuote = useUIStore((state) => state.setQuote)
  const widthFull = useUIStore((state) => state.widthFull)

  const quoteMsg = useCallback(() => {
    let input = getMessageText(msg)
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n')
    input += '\n\n-------------------\n\n'
    setQuote(input)
  }, [msg, setQuote])

  const {
    requestStop: requestMessageStop,
    status: messageStopStatus,
    stopAndWait: stopMessageAndWait,
  } = useMessageGenerationStop(sessionId, msg.id)

  const handleStop = useCallback(async (): Promise<boolean> => {
    if (msg.generating) {
      try {
        await stopMessageAndWait()
        return true
      } catch {
        return false
      }
    }
    await modifyMessage(sessionId, { ...msg, generating: false }, true)
    return true
  }, [msg, sessionId, stopMessageAndWait])

  const generationLocked = isGenerationLocked(sessionLocks)

  // Static mode policy (hidden entries), as opposed to the transient
  // sessionLocks gates (disabled + notice). Work mode allows delete and
  // assistant edits (last output text only); user messages may only be
  // edited together with a resend.
  const canReplyBelow = isActionAvailableInMode('reply-below', sessionMode)
  const canDeleteMessage = isActionAvailableInMode('delete-message', sessionMode)
  const [confirmCacheBreakingDelete, setConfirmCacheBreakingDelete] = useState(false)
  const canEditMessage = msg.role === 'user' || isActionAvailableInMode('edit-assistant-message', sessionMode)
  const editIsResendOnly = msg.role === 'user' && !isActionAvailableInMode('save-message-edit', sessionMode)
  const lastOutputTextOnly = shouldRestrictMessageEditToLastOutput(sessionMode, msg.role)

  const notifyActionBlocked = useCallback(
    (reason: SessionActionBlockReason) => {
      void notifySessionLockBlocked(reason, t)
    },
    [t]
  )

  const replyAgain = useCallback(async () => {
    const gate = getSessionActionGate('regenerate', sessionLocks)
    if (!gate.allowed) {
      notifyActionBlocked(gate.reason)
      return
    }
    if (msg.generating && !(await handleStop())) return
    if (!(await prepareTranscriptBranchCreation(sessionId))) return
    await regenerateInNewFork(sessionId, msg)
  }, [sessionLocks, handleStop, msg, notifyActionBlocked, sessionId])
  // Every retry of this reply (whole message or last step, from any surface)
  // shares one run: the reply shows as working from the trigger until the
  // retry takes over, which waits on a storage commit, and repeated triggers
  // in the meantime are ignored.
  const { pending: retryPending, run: runRetry } = useSingleFlightAction()
  const handleRefresh = useCallback(() => runRetry(replyAgain), [runRetry, replyAgain])
  const showGenerating = Boolean(msg.generating) || retryPending

  // Tracking is best-effort and must never block or break the accept/decline
  // action, so this fetches the session on its own and swallows failures.
  const trackAgentModeSuggestionActionAsync = useCallback(
    (action: 'accept' | 'decline') => {
      void Promise.all([
        rendererApplication.sessions.getSessionHeader(sessionId),
        rendererApplication.sessions.readPreviousUserMessage(sessionId, msg.id),
      ])
        .then(([read, previousUser]) => {
          const session = read?.header
          const fileCount = previousUser?.files?.length ?? 0
          trackAgentModeSuggestionAction({
            action,
            hasFiles: fileCount > 0,
            fileCount,
            context: {
              sessionId,
              mode: action === 'accept' ? 'work_mode' : 'chat_mode',
              provider: session?.settings?.provider,
              model: session?.settings?.modelId,
            },
          })
        })
        .catch(() => {})
    },
    [msg.id, sessionId]
  )

  const agentModeSuggestionHandledRef = useRef(false)

  const handleStartAgentModeResponse = useCallback(async () => {
    if (agentModeSuggestionHandledRef.current) return
    agentModeSuggestionHandledRef.current = true
    trackAgentModeSuggestionActionAsync('accept')
    try {
      await lockSessionAgentMode(sessionId, 'message_sent')
      const nextMsg = resetMessageForAgentModeResponse(msg)
      await modifyMessage(sessionId, nextMsg, true)
      await generate(sessionId, nextMsg, { operationType: 'send_message', agentModeEntrySource: 'suggestion_accept' })
    } catch (error) {
      agentModeSuggestionHandledRef.current = false
      throw error
    }
  }, [trackAgentModeSuggestionActionAsync, msg, sessionId])

  const handleContinueNormalResponse = useCallback(async () => {
    if (agentModeSuggestionHandledRef.current) return
    agentModeSuggestionHandledRef.current = true
    trackAgentModeSuggestionActionAsync('decline')
    try {
      await setSessionAgentMode(sessionId, 'off', { source: 'system' })
      const nextMsg = resetMessageForAgentModeResponse(msg)
      await modifyMessage(sessionId, nextMsg, true)
      await generate(sessionId, nextMsg, { operationType: 'send_message', skipAgentModeSuggestion: true })
    } catch (error) {
      agentModeSuggestionHandledRef.current = false
      throw error
    }
  }, [trackAgentModeSuggestionActionAsync, msg, sessionId])

  const lastStepForRetry = useMemo(() => findLastRetryableToolCallPart(msg), [msg])

  const handleRetryWholeMessage = useCallback(async () => {
    setRetryChoiceOpened(false)
    await handleRefresh()
  }, [handleRefresh])

  const retryLastStep = useCallback(
    (toolCallId: string) =>
      runRetry(async () => {
        const gate = getSessionActionGate('regenerate', sessionLocks)
        if (!gate.allowed) {
          notifyActionBlocked(gate.reason)
          return
        }
        setRetryChoiceOpened(false)
        await retryFromLastToolCallAfterApiError(sessionId, msg.id, toolCallId)
      }),
    [runRetry, sessionLocks, msg.id, notifyActionBlocked, sessionId]
  )

  const handleRetryLastStep = useCallback(async () => {
    if (lastStepForRetry) await retryLastStep(lastStepForRetry.toolCallId)
  }, [lastStepForRetry, retryLastStep])

  const handleErrorTipRetry = useCallback(
    () => (lastStepForRetry ? retryLastStep(lastStepForRetry.toolCallId) : handleRefresh()),
    [handleRefresh, lastStepForRetry, retryLastStep]
  )

  const handleMessageRetry = useCallback(async () => {
    if (lastStepForRetry) {
      setRetryChoiceOpened(true)
      return
    }
    await handleRefresh()
  }, [handleRefresh, lastStepForRetry])

  const { gate: replyBelowGate, run: onGenerateMore } = useReplyBelowAction(
    sessionId,
    msg.id,
    msg.generating,
    sessionLocks
  )

  const onCopyMsg = useCallback(() => {
    copyToClipboard(stripKbCitationLinks(getMessageText(msg, true, false)))
    toastActions.add(t('copied to clipboard'), 2000)
  }, [msg, t])

  // 复制特定 reasoning 内容
  const onCopyReasoningContent =
    (content: string): MouseEventHandler<HTMLButtonElement> =>
    (e) => {
      e.stopPropagation()
      if (content) {
        copyToClipboard(content)
        toastActions.add(t('copied to clipboard'))
      }
    }

  const onReport = useCallback(async () => {
    await NiceModal.show('report-content', { contentId: getMessageText(msg) || msg.id })
  }, [msg])

  const isSignedIn = useAuthInfoStore(selectIsSignedIn)
  const licenseKey = useSettingsStore((state) => state.licenseKey)
  const canSendFeedback = isSignedIn || Boolean(licenseKey)

  const onFeedback = useCallback(
    (rating: MessageRating) => {
      if (msg.feedback === rating) return
      const messageError = msg.error || (msg.errorCode !== undefined ? String(msg.errorCode) : undefined)
      void NiceModal.show('message-feedback', {
        rating,
        messageId: msg.id,
        sessionId,
        messageTimestamp: msg.timestamp,
        modelId: msg.modelId,
        aiProvider: msg.aiProvider,
        error: messageError,
        requestId: messageError ? resolveRequestId({ errorExtra: msg.errorExtra }) : undefined,
      })
    },
    [
      msg.aiProvider,
      msg.error,
      msg.errorCode,
      msg.errorExtra,
      msg.feedback,
      msg.id,
      msg.modelId,
      msg.timestamp,
      sessionId,
    ]
  )
  const feedbackOptions = [
    {
      rating: 'like',
      label: t('Good response'),
      testId: TestId.message.actionBarLike,
      icon: IconThumbUp,
      activeIcon: IconThumbUpFilled,
    },
    {
      rating: 'dislike',
      label: t('Bad response'),
      testId: TestId.message.actionBarDislike,
      icon: IconThumbDown,
      activeIcon: IconThumbDownFilled,
    },
  ] as const satisfies readonly {
    rating: MessageRating
    label: string
    testId: string
    icon: React.ElementType<IconProps>
    activeIcon: React.ElementType<IconProps>
  }[]

  const stopStreamingReplyBeforeRemoval = useCallback(
    async () => !msg.generating || (await handleStop()),
    [handleStop, msg.generating]
  )

  const onDelMsg = useCallback(
    async (scope: MessageRemovalScope = 'message') => {
      const shouldConfirmCacheBreak =
        confirmCacheBreakingDelete || (await shouldConfirmPromptCacheDelete?.(msg.id, 'message')) === true
      if (shouldConfirmCacheBreak && !(await confirmPromptCacheBreakingAction('delete-historical-message'))) {
        return
      }
      if (!(await stopStreamingReplyBeforeRemoval())) return
      await removeMessage(sessionId, msg.id, scope)
    },
    [confirmCacheBreakingDelete, msg.id, sessionId, shouldConfirmPromptCacheDelete, stopStreamingReplyBeforeRemoval]
  )

  const onDelForkMsg = useCallback(() => {
    void NiceModal.show<DeleteMessageScopeResult>('delete-message-scope').then((scope) => {
      if (scope) return onDelMsg(scope)
    })
  }, [onDelMsg])

  const onEditClick = useCallback(async () => {
    // The UI hides the edit entry for a streaming message, but guard anyway:
    // saving a snapshot of it would be silently overwritten by the next chunk.
    const editGate = getSessionActionGate('edit-message', sessionLocks, { messageGenerating: msg.generating })
    if (!editGate.allowed) {
      notifyActionBlocked(editGate.reason)
      return
    }
    // Plain saves are safe while replies stream, but Save & Resend is a
    // regenerate-class action and stays locked like Retry.
    const resendGate = getSessionActionGate('save-and-resend', sessionLocks, { messageGenerating: msg.generating })
    if (editIsResendOnly && !resendGate.allowed) {
      // Work-mode user edits must resend; with the resend gate closed the
      // editor would have no primary action left, so surface the block instead.
      notifyActionBlocked(resendGate.reason)
      return
    }
    await NiceModal.show('message-edit', {
      sessionId,
      msg,
      hideSaveAndResend: !resendGate.allowed,
      resendOnly: editIsResendOnly,
      lastOutputTextOnly,
    })
  }, [sessionLocks, msg, notifyActionBlocked, sessionId, editIsResendOnly, lastOutputTextOnly])

  const onViewMessageJson = useCallback(async () => {
    await NiceModal.show('json-viewer', { title: t('Message Raw JSON'), data: msg })
  }, [msg, t])

  // Units like "tokens", "words", "tkn", "s" are intentionally kept as hardcoded English
  // because they are technical/universal abbreviations that remain readable across all locales.
  const tips: { label: string; tooltip?: string }[] = []
  if (msg.role === 'assistant' && header.meta.model) {
    tips.push({ label: header.meta.model, tooltip: [header.name, header.detail].filter(Boolean).join(' · ') })
  }
  if (props.sessionType === 'chat' || !props.sessionType) {
    if (showTokenUsed && msg.role === 'assistant' && !msg.generating) {
      const tokenDisplay = getMessageTokenDisplay(msg)
      if (tokenDisplay) {
        tips.push({
          label: `${tokenDisplay.totalTokens} tokens`,
          tooltip: t('Total tokens consumed') as string,
        })
        if (tokenDisplay.cachedInputTokens) {
          tips.push({
            label: `${tokenDisplay.cachedInputTokens} cached`,
            tooltip: t('Cached input tokens') as string,
          })
        }
      }
    }
    if (showWordCount && !msg.generating) {
      const wc = msg.wordCount !== undefined ? msg.wordCount : countWord(getMessageText(msg))
      tips.push({ label: `${wc} words`, tooltip: t('Word count') as string })
    }
    if (showFirstTokenLatency && msg.role === 'assistant' && !msg.generating) {
      if (msg.firstTokenLatency)
        tips.push({
          label: `${(msg.firstTokenLatency / 1000).toFixed(1)}s`,
          tooltip: t('First token latency') as string,
        })
    }
  } else if (props.sessionType === 'picture') {
    if (props.msg.role === 'assistant' && props.msg.style) {
      tips.push({ label: props.msg.style })
    }
  }

  const finishTip = getMessageFinishTip(msg, t)

  if (showMessageTimestamp && msg.timestamp !== undefined) {
    tips.push({ label: formatMessageTimestamp(msg.timestamp) })
  }

  const trackWithSessionName = useCallback(
    async (event: string) => {
      const read = await rendererApplication.sessions.getSessionHeader(sessionId).catch(() => null)
      trackJkClickEvent(event, {
        pageName: JK_PAGE_NAMES.CHAT_PAGE,
        content: read?.header.name,
      })
    },
    [sessionId]
  )
  const onCodeCopy = useCallback(() => {
    trackWithSessionName(JK_EVENTS.COPY_CODE_CLICK)
  }, [trackWithSessionName])
  const onPreviewWebpage = useCallback(() => {
    trackWithSessionName(JK_EVENTS.PREVIEW_WEBPAGE_CLICK)
  }, [trackWithSessionName])

  const contentParts = msg.contentParts || []
  const leadingStatuses = useMemo(
    () => msg.status?.filter((status) => status.type !== 'preparing_tool_call'),
    [msg.status]
  )
  const preparingToolCallStatuses = useMemo(
    () => msg.status?.filter((status) => status.type === 'preparing_tool_call'),
    [msg.status]
  )
  const downloadArtifactParts = useMemo(
    () =>
      contentParts.filter(
        (item): item is MessageToolCallPart =>
          item.type === 'tool-call' && (item as MessageToolCallPart).toolName === 'create_download'
      ),
    [contentParts]
  )
  // Generated images are an outcome of the run, not a step of it: they are shown in the
  // artifacts area so the collapsed work process never hides them.
  const imageArtifactParts = useMemo(
    () =>
      contentParts.filter(
        (item): item is MessageToolCallPart =>
          item.type === 'tool-call' &&
          getAcceptedImageBackgroundTaskResult((item as MessageToolCallPart).result) !== null
      ),
    [contentParts]
  )

  // Normalize provider-specific non-streaming reasoning order before deciding
  // which text belongs to the process timeline and which text is the final answer.
  const { orderedContentParts, lastWorkStep, groupedContentParts } = useMemo(
    () => createMessageTimelineLayout(contentParts, msg.isStreamingMode),
    [contentParts, msg.isStreamingMode]
  )

  // Total time the assistant spent "working" on this message (thinking + tools).
  // Prefer the wall-clock generation time, but never report less than the sum of
  // the individual step durations (covers resumed/appended runs).
  const workDurationMs = useMemo(() => {
    let sum = 0
    for (const part of orderedContentParts) {
      if ((part.type === 'reasoning' || part.type === 'tool-call') && part.duration) {
        sum += part.duration
      }
    }
    return Math.max(msg.generationDuration ?? 0, sum)
  }, [orderedContentParts, msg.generationDuration])

  const workStepCount = useMemo(
    () => orderedContentParts.filter((p) => p.type === 'reasoning' || p.type === 'tool-call').length,
    [orderedContentParts]
  )

  // There is something to fold when a thinking/tool step exists before the last
  // content part (so collapsing hides the process and keeps the final answer).
  const hasFoldableProcess = useMemo(
    () =>
      orderedContentParts.some(
        (p, i) => (p.type === 'reasoning' || p.type === 'tool-call') && i < orderedContentParts.length - 1
      ),
    [orderedContentParts]
  )

  // Offer the collapsible process summary on any finished assistant run that has
  // a multi-step process worth hiding. With a single step there is nothing to fold —
  // the step renders its own duration inline — so skip the collapse header entirely.
  // A run paused on a decision has not finished: it resumes in place once the user
  // answers, so it keeps its steps open instead of folding for the length of the pause.
  const awaitingDecision = useMemo(
    () => orderedContentParts.some((p) => p.type === 'tool-call' && p.state === 'paused'),
    [orderedContentParts]
  )
  const showWorkSummary =
    msg.role === 'assistant' && !msg.generating && !awaitingDecision && hasFoldableProcess && workStepCount > 1
  const workStepLabel = t('{{count}} steps', { count: workStepCount })
  const workSummaryLabel =
    workDurationMs >= 1000
      ? `${t('Worked for {{time}}', { time: formatElapsedTime(workDurationMs) })} · ${workStepLabel}`
      : workStepLabel
  const [processCollapsed, setProcessCollapsed] = useProcessTimelineCollapse(
    props.sessionMode,
    msg.generating,
    JSON.stringify([sessionId, msg.id])
  )

  // When collapsed, hide the process and show the final answer. The answer can span
  // multiple parts after the last step (e.g. text + image), so show the whole answer
  // region rather than only the last part.
  // The step the timeline singles out is the message's last one, so it still reads as
  // the end of the run when an image or an answer splits the message into step groups.
  const displayGroups = useMemo<typeof groupedContentParts>(
    () =>
      showWorkSummary && processCollapsed
        ? createCollapsedDisplayGroups(orderedContentParts, lastWorkStep)
        : groupedContentParts,
    [showWorkSummary, processCollapsed, groupedContentParts, orderedContentParts, lastWorkStep]
  )

  // Renders an intermediate text block inside the step timeline, reusing the same
  // markdown settings as the main answer text.
  const messageKbCitations = useMemo(() => {
    if (props.kbCitations !== undefined) {
      return props.kbCitations
    }
    const extracted = extractKbCitationsFromMessage(msg)
    return extracted.size > 0 ? extracted : EMPTY_KB_CITATIONS
  }, [msg, props.kbCitations])

  const renderTimelineText = useCallback(
    (part: MessageTextPart, index: number): React.ReactNode =>
      enableMarkdownRendering ? (
        <Markdown
          className={MARKDOWN_TEXT_CLASS}
          uniqueId={`${msg.id}-step-${index}`}
          sessionId={sessionId}
          enableLaTeXRendering={enableLaTeXRendering}
          enableMermaidRendering={enableMermaidRendering}
          generating={msg.generating}
          kbCitations={messageKbCitations.size > 0 ? messageKbCitations : undefined}
          onCodeCopy={onCodeCopy}
          onPreviewWebpage={onPreviewWebpage}
        >
          {part.text || ''}
        </Markdown>
      ) : (
        <div className={PLAIN_TEXT_CLASS}>{part.text}</div>
      ),
    [
      enableMarkdownRendering,
      enableLaTeXRendering,
      enableMermaidRendering,
      messageKbCitations,
      msg.generating,
      msg.id,
      onCodeCopy,
      onPreviewWebpage,
      sessionId,
    ]
  )

  const renderCollapseButton = (className?: string) => (
    <span
      className={cn(
        'cursor-pointer text-xs font-medium text-chatbox-tint-brand',
        'hover:text-chatbox-tint-brand-hover px-1.5 py-0.5 rounded',
        'hover:bg-chatbox-background-brand-secondary transition-colors',
        className
      )}
      onClick={() => setIsCollapsed(!isCollapsed)}
    >
      {isCollapsed ? t('Expand') : t('Collapse')}
    </span>
  )

  const onClickAssistantAvatar = () => {
    uiStore.getState().openSessionPanel(props.sessionId, 'settings')
  }

  const [compactHereOpened, setCompactHereOpened] = useState(false)
  const compactHereOffered =
    compactHereAvailable && !readOnly && canCompactUpToMessage(msg, { pictureSession: props.sessionType === 'picture' })
  const compactHereAllowed = getSessionActionGate('compact-here', sessionLocks, {
    messageGenerating: msg.generating,
  }).allowed
  const compactHereMenuItem = useMemo<ActionMenuItemProps | null>(
    () =>
      compactHereOffered
        ? {
            text: t('Compact up to here'),
            icon: IconFileZip,
            disabled: !compactHereAllowed,
            onClick: () => setCompactHereOpened(true),
          }
        : null,
    [compactHereOffered, compactHereAllowed, t]
  )

  const actionMenuItems = useMemo<ActionMenuItemProps[]>(
    () => [
      ...(isSmallScreen
        ? [
            !msg.generating &&
              msg.role === 'assistant' && {
                text: t('Reply Again'),
                icon: IconReload,
                testId: TestId.message.actionMenuRetry,
                onClick: handleMessageRetry,
              },
            canReplyBelow &&
              msg.role !== 'assistant' && {
                text: t('Reply Again Below'),
                icon: IconArrowDown,
                testId: TestId.message.actionMenuRetryBelow,
                disabled: !replyBelowGate.allowed,
                onClick: onGenerateMore,
              },
            canEditMessage &&
              !msg.model?.startsWith('Chatbox-AI') &&
              !(msg.role === 'assistant' && props.sessionType === 'picture') && {
                text: t('Edit'),
                icon: IconPencil,
                testId: TestId.message.actionMenuEdit,
                onClick: onEditClick,
              },
            !(props.sessionType === 'picture' && msg.role === 'assistant') && {
              text: t('copy'),
              icon: IconCopy,
              testId: TestId.message.actionMenuCopy,
              onClick: onCopyMsg,
            },
            !msg.generating &&
              props.sessionType === 'picture' &&
              msg.role === 'assistant' && {
                text: t('Generate More Images Below'),
                icon: IconPhotoPlus,
                onClick: onGenerateMore,
              },
          ].filter((i) => !!i)
        : []),
      {
        text: t('Quote'),
        icon: IconQuoteFilled,
        testId: TestId.message.actionQuote,
        onClick: quoteMsg,
      },
      ...(compactHereMenuItem ? [compactHereMenuItem] : []),
      { divider: true },
      ...(msg.role === 'assistant'
        ? [
            {
              text: t('report'),
              icon: IconMessageReport,
              onClick: onReport,
            },
          ]
        : []),
      ...(process.env.NODE_ENV === 'development'
        ? [
            {
              text: t('View Message JSON'),
              icon: IconCode,
              onClick: onViewMessageJson,
            },
          ]
        : []),
      ...(canDeleteMessage
        ? [
            {
              doubleCheck: !atForkPoint && !confirmCacheBreakingDelete,
              text: t('delete'),
              icon: IconTrash,
              color: 'chatbox-error',
              testId: TestId.message.actionDelete,
              confirmTestId: TestId.message.actionDeleteConfirm,
              confirmPanelTestId: TestId.message.deleteConfirmation,
              onClick: atForkPoint ? onDelForkMsg : () => onDelMsg(),
            },
          ]
        : []),
    ],
    [
      t,
      msg.role,
      onReport,
      quoteMsg,
      onDelMsg,
      onViewMessageJson,
      isSmallScreen,
      handleMessageRetry,
      msg.generating,
      onGenerateMore,
      onEditClick,
      onCopyMsg,
      msg.model,
      props.sessionType,
      canReplyBelow,
      replyBelowGate.allowed,
      canEditMessage,
      canDeleteMessage,
      confirmCacheBreakingDelete,
      compactHereMenuItem,
      onDelForkMsg,
      atForkPoint,
    ]
  )
  const [actionMenuOpened, setActionMenuOpened] = useState(false)
  const [feedbackMenuOpened, setFeedbackMenuOpened] = useState(false)
  const [pointerReached, setPointerReached] = useState(false)
  const mountActionButtons = useCallback(() => setPointerReached(true), [])
  const actionButtonsMounted = pointerReached || buttonGroup === 'always' || actionMenuOpened || feedbackMenuOpened
  const actionMenuRequest = useRef(0)
  const handleActionMenuChange = useCallback(
    (opened: boolean) => {
      setActionMenuOpened(opened)
      const request = ++actionMenuRequest.current
      setConfirmCacheBreakingDelete(false)
      if (opened && canDeleteMessage && !isPromptCacheBreakConfirmDismissed('delete-historical-message')) {
        void Promise.resolve(shouldConfirmPromptCacheDelete?.(msg.id, 'message'))
          .then((confirm) => {
            if (actionMenuRequest.current === request) setConfirmCacheBreakingDelete(confirm === true)
          })
          .catch((error) => console.error('Unable to read delete context', error))
      }
    },
    [canDeleteMessage, msg.id, shouldConfirmPromptCacheDelete]
  )

  const conversationRole = msg.role === 'user' || msg.role === 'assistant' ? msg.role : null
  const messageLayoutValue = isBubbleLayout ? 'bubble' : 'classic'
  const isRightAlignedMessage = msg.role === 'user' && isUserMessageOnRight(messageLayoutValue)
  const className = cn(
    customClassName,
    highlighted &&
      'rounded-xl bg-chatbox-background-brand-secondary ring-2 ring-inset ring-chatbox-tint-brand transition-colors duration-500'
  )
  const messageRoleClass = getMessageRoleClass(msg.role)
  const shouldShowAvatar = showAvatar ?? true
  const rowLayout = getConversationRowLayout(isSmallScreen, shouldShowAvatar, messageLayoutValue, widthFull)
  const statusElements = <MessageStatuses statuses={leadingStatuses} />
  const errorTipsElement = (
    <MessageErrTips
      msg={msg}
      sessionId={sessionId}
      onRetry={!readOnly && msg.role === 'assistant' ? handleErrorTipRetry : undefined}
    />
  )

  const messageContent = (
    <>
      <div
        data-testid={TestId.message.content}
        className={
          conversationRole
            ? getConversationContentClassName({
                layout: messageLayoutValue,
                role: conversationRole,
                isSmallScreen,
                errorOnly: isErrorOnlyMessage(msg),
                // Short RTL paragraphs need room to reach the end of the assistant column.
                spansColumn: rowLayout.spansColumn || conversationRole === 'assistant',
              })
            : `inline-block max-w-full min-w-0 bg-chatbox-background-secondary px-4 rounded-lg ${GLASS_FILL_CLASS}`
        }
      >
        <Box
          className={cn('msg-content', { 'msg-content-small': small, 'msg-content-trim-end': isSmallScreen })}
          sx={small ? { fontSize: theme.typography.body2.fontSize } : {}}
        >
          {showWorkSummary && (
            <Flex
              align="center"
              gap={4}
              className="cursor-pointer w-fit mb-1 select-none opacity-80 hover:opacity-100 transition-opacity"
              onClick={() => setProcessCollapsed((v) => !v)}
            >
              <ScalableIcon icon={IconClockHour3} size={13} className="flex-none text-chatbox-tint-tertiary" />
              <Text size="xs" c="chatbox-tertiary">
                {workSummaryLabel}
              </Text>
              <ScalableIcon
                icon={IconChevronDown}
                size={13}
                className={cn(
                  'flex-none text-chatbox-tint-tertiary transition-transform',
                  processCollapsed ? '' : 'rotate-180'
                )}
              />
            </Flex>
          )}
          {msg.reasoningContent && !(showWorkSummary && processCollapsed) && (
            <ReasoningContentUI message={msg} onCopyReasoningContent={onCopyReasoningContent} />
          )}
          {getMessageText(msg, true, true).trim() === '' && <p></p>}
          {displayGroups.length > 0 &&
            (needCollapse && isCollapsed ? (
              <div className="flex min-w-0 items-center gap-2 py-2">
                <span className="min-w-0 flex-1 truncate">
                  {getMessagePreviewText(msg, COLLAPSED_PREVIEW_MAX_LENGTH)}
                </span>
                {renderCollapseButton('shrink-0')}
              </div>
            ) : (
              <div>
                {displayGroups.map((item, index) =>
                  item.type === 'reasoning' ? (
                    <div key={`reasoning-${msg.id}-${index}`}>
                      <ReasoningContentUI message={msg} part={item} onCopyReasoningContent={onCopyReasoningContent} />
                    </div>
                  ) : item.type === 'text' ? (
                    <div key={`text-${msg.id}-${index}`}>
                      {enableMarkdownRendering ? (
                        <Markdown
                          className={MARKDOWN_TEXT_CLASS}
                          uniqueId={`${msg.id}-${index}`}
                          sessionId={sessionId}
                          enableLaTeXRendering={enableLaTeXRendering}
                          enableMermaidRendering={enableMermaidRendering}
                          generating={msg.generating}
                          kbCitations={messageKbCitations.size > 0 ? messageKbCitations : undefined}
                          onCodeCopy={onCodeCopy}
                          onPreviewWebpage={onPreviewWebpage}
                        >
                          {item.text || ''}
                        </Markdown>
                      ) : (
                        <StreamingTextFade
                          text={item.text}
                          streamKey={`${msg.id}-${index}`}
                          generating={msg.role === 'assistant' && msg.generating === true}
                          className={PLAIN_TEXT_CLASS}
                        />
                      )}
                    </div>
                  ) : item.type === 'info' &&
                    typeof item.values?.kind === 'string' &&
                    item.values.kind.startsWith('deepseek-') ? (
                    <DeepSeekInfo key={`info-${index}`} part={item} />
                  ) : item.type === 'info' ? (
                    <Flex key={`info-${item.text}`} className="mb-2 ">
                      <Flex
                        className="bg-chatbox-background-brand-secondary border-0 border-l-2 border-solid border-chatbox-tint-brand rounded-r-md"
                        align="center"
                        gap="xxs"
                        px="xs"
                      >
                        <ScalableIcon icon={IconInfoCircle} size={16} className="flex-none text-chatbox-tint-brand" />
                        <Text size="xs" c="chatbox-brand">
                          {item.text}
                        </Text>
                      </Flex>
                    </Flex>
                  ) : item.type === 'agent-mode-suggestion' ? (
                    <Flex key={`agent-mode-suggestion-${msg.id}-${index}`} className="mb-2 w-full">
                      <Flex
                        className={`w-full max-w-[760px] bg-chatbox-background-secondary border border-solid border-chatbox-border-primary rounded-lg shadow-sm overflow-hidden ${GLASS_FILL_CLASS}`}
                        align="stretch"
                      >
                        <div className="w-1 shrink-0 bg-chatbox-tint-brand" />
                        <Flex align="center" gap="sm" px="sm" py="sm" className="min-w-0 flex-1" wrap="wrap">
                          <Flex align="center" gap="sm" className="min-w-0 max-w-full flex-1 basis-[240px]">
                            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-chatbox-background-brand-secondary text-chatbox-tint-brand">
                              <ScalableIcon icon={IconRobot} size={18} />
                            </div>
                            <Stack gap={2} className="min-w-0 flex-1">
                              <Text size="sm" fw={600} c="chatbox-primary">
                                {t('Work Mode suggested')}
                              </Text>
                              {item.reason && (
                                <Text size="xs" c="chatbox-secondary" className="break-words [overflow-wrap:anywhere]">
                                  {item.reason}
                                </Text>
                              )}
                            </Stack>
                          </Flex>
                          <Flex gap="xs" className="max-w-full" wrap="wrap">
                            <Button
                              size="xs"
                              variant="subtle"
                              color="gray"
                              className="max-w-full shrink-0"
                              onClick={handleContinueNormalResponse}
                            >
                              {t('Continue in Chat Mode')}
                            </Button>
                            <Button
                              size="xs"
                              variant="light"
                              color="chatbox-brand"
                              className="max-w-full shrink-0"
                              leftSection={<IconRobot size={14} />}
                              onClick={handleStartAgentModeResponse}
                            >
                              {t('Use Work Mode')}
                            </Button>
                          </Flex>
                        </Flex>
                      </Flex>
                    </Flex>
                  ) : item.type === 'image' ? (
                    props.sessionType !== 'picture' && (
                      <div key={`image-${item.storageKey}`} className="my-2">
                        <PictureGallery
                          key={`image-${item.storageKey}`}
                          pictures={[item]}
                          compact={msg.role === 'user'}
                        />
                        {item.ocrResult && (
                          <div
                            className="my-2 p-2 rounded-lg cursor-pointer transition-colors"
                            onClick={async (e) => {
                              e.stopPropagation()
                              await NiceModal.show('content-viewer', {
                                title: t('OCR Text Content'),
                                content: item.ocrResult,
                              })
                            }}
                          >
                            {msg.role === 'user' && isBubbleLayout ? (
                              <>
                                <span className="block mb-1 text-xs text-white/80">
                                  {t('OCR Text')} ({item.ocrResult.length} {t('characters')})
                                </span>
                                <span className="block text-sm text-white line-clamp-2" title={item.ocrResult}>
                                  {item.ocrResult}
                                </span>
                                <span className="block mt-1 text-xs text-white/60">{t('Click to view full text')}</span>
                              </>
                            ) : (
                              <>
                                <Text size="xs" className="block mb-1" c="chatbox-tertiary">
                                  {t('OCR Text')} ({item.ocrResult.length} {t('characters')})
                                </Text>
                                <Text size="sm" className="line-clamp-2" c="chatbox-secondary" title={item.ocrResult}>
                                  {item.ocrResult}
                                </Text>
                                <Text size="xs" className="mt-1 inline-block" c="chatbox-brand">
                                  {t('Click to view full text')}
                                </Text>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  ) : 'parts' in item && item.type === 'step_group' ? (
                    <StepTimelineUI
                      key={`step-group-${msg.id}-${index}`}
                      parts={item.parts}
                      message={msg}
                      sessionId={sessionId}
                      messageId={msg.id}
                      onCopyReasoningContent={onCopyReasoningContent}
                      renderText={renderTimelineText}
                    />
                  ) : item.type === 'tool-call' ? (
                    <ToolCallPartUI
                      key={item.toolCallId}
                      part={item as MessageToolCallPart}
                      sessionId={sessionId}
                      messageId={msg.id}
                    />
                  ) : null
                )}
              </div>
            ))}
          {platform.type === 'desktop' &&
            msg.role === 'assistant' &&
            msg.contentParts.some(
              (part) => part.type === 'tool-call' && taskActions.has(part.toolName) && part.state === 'result'
            ) && (
              <Suspense fallback={null}>
                <ScheduledTaskCard message={msg} />
              </Suspense>
            )}
          <MessageArtifactsUI
            imageParts={imageArtifactParts}
            downloadParts={msg.generating ? [] : downloadArtifactParts}
            sessionId={sessionId}
            messageId={msg.id}
          />
          {preparingToolCallStatuses?.map((status) => (
            <PreparingToolCallStatus key={`preparing-tool-call-${status.toolName ?? 'tool-call'}`} status={status} />
          ))}
        </Box>
        {props.sessionType === 'picture' && contentParts.filter((p) => p.type === 'image').length > 0 && (
          <PictureGallery pictures={contentParts.filter((p) => p.type === 'image')} onReport={onReport} />
        )}
        {isBubbleLayout && errorTipsElement}
        <Modal
          opened={retryChoiceOpened}
          onClose={() => setRetryChoiceOpened(false)}
          title={t('Retry failed response')}
          centered
        >
          <Stack gap="sm">
            <Text size="sm" c="chatbox-secondary">
              {t('The response failed after the last step. What would you like to retry?')}
            </Text>
            <Button color="chatbox-brand" onClick={handleRetryLastStep}>
              {t('Retry from last step')}
            </Button>
            <Button variant="light" color="chatbox-brand" onClick={handleRetryWholeMessage}>
              {t('Retry whole message')}
            </Button>
          </Stack>
        </Modal>
        {needCollapse && !isCollapsed && renderCollapseButton('block w-fit ml-auto mb-2')}
        {msg.generating && contentParts.length === 0 && (
          <div
            className={cn(
              'inline-flex items-center gap-1.5 py-3',
              isBubbleLayout ? `px-1 rounded-lg bg-chatbox-background-secondary ${GLASS_FILL_CLASS}` : 'px-4'
            )}
          >
            <Loading />
          </div>
        )}
        {!isBubbleLayout && msg.error && <div className="mt-2">{errorTipsElement}</div>}
        {finishTip && (
          <Flex align="flex-start" gap={6} mt="xs" role="status">
            <ScalableIcon icon={IconInfoCircle} size={14} className="flex-none mt-[2px] text-chatbox-tint-tertiary" />
            <Text size="xs" c="chatbox-tertiary" lh={1.45}>
              {finishTip}
              {msg.finishReason === 'length' && (
                <>
                  {' '}
                  <Trans
                    i18nKey="You can also adjust Max Output Tokens in <settings>Conversation Settings</settings>."
                    components={{
                      settings: (
                        <Anchor component="button" size="xs" c="chatbox-brand" onClick={onClickAssistantAvatar} />
                      ),
                    }}
                  />
                </>
              )}
            </Text>
          </Flex>
        )}
        {leadingStatuses && leadingStatuses.length > 0 && <div className="mt-2">{statusElements}</div>}
      </div>
    </>
  )

  const tipsElements =
    !msg.generating &&
    tips.length > 0 &&
    tips.map((tip, i) => {
      const text = (
        <Text key={i} size="11px" c="chatbox-tertiary" ff="monospace" lh={1.4} className="whitespace-nowrap">
          {i > 0 ? `· ${tip.label}` : tip.label}
        </Text>
      )
      return tip.tooltip ? (
        <Tooltip1 key={i} label={tip.tooltip} withArrow>
          {text}
        </Tooltip1>
      ) : (
        text
      )
    })

  const showConcurrentReplyStop =
    messageStopStatus !== 'idle' ||
    shouldShowConcurrentReplyStop({
      allowStop: allowGeneratingStop,
      cancellable: isCancellableGeneratingAssistantMessage(msg, generationRuntimeActive),
      generatingReplyCount: sessionLocks.generatingReplyCount,
      sessionType: props.sessionType,
    })
  const messageStopLabel =
    messageStopStatus === 'stopping'
      ? t('Stopping this reply...')
      : messageStopStatus === 'failed'
        ? t('Retry stopping this reply')
        : t('Stop generating this reply')
  // Wide layouts lay the action row flat under the message; small screens float it as a card that stays in view at the
  // bottom of the screen while a long message scrolls past.
  const actionBarStickyClass = isSmallScreen ? 'sticky bottom-4' : ''
  const actionBarCardClass = isSmallScreen
    ? `p-xxs bg-chatbox-background-primary rounded-lg border-[0.5px] border-solid border-chatbox-border-primary shadow-sm ${GLASS_SURFACE_CLASS}`
    : ''
  const generatingActions = showConcurrentReplyStop && (
    <Flex gap={0} m="4px -4px -4px -4px" align="center" className={actionBarStickyClass}>
      <Flex gap={0} align="center" className={actionBarCardClass}>
        {messageStopStatus === 'failed' && (
          <Text size="xs" c="chatbox-error" px={4} role="alert">
            {t('Stop failed')}
          </Text>
        )}
        <MessageActionIcon
          icon={messageStopStatus === 'stopping' ? IconLoader2 : IconPlayerStopFilled}
          tooltip={messageStopLabel}
          iconClassName={messageStopStatus === 'stopping' ? 'animate-spin' : undefined}
          disabled={messageStopStatus === 'stopping'}
          onClick={() => {
            requestMessageStop()
          }}
        />
      </Flex>
    </Flex>
  )

  const actionButtons = !readOnly && buttonGroup !== 'none' && !showGenerating && (
    <Flex
      gap={0}
      m="4px -4px -4px -4px"
      className={clsx(
        'transition-opacity',
        getMessageActionVisibilityClass(actionMenuOpened || feedbackMenuOpened || buttonGroup === 'always'),
        actionBarStickyClass
      )}
      align="center"
    >
      <Flex data-testid={TestId.message.actionBar} gap={0} align="center" className={actionBarCardClass}>
        {actionButtonsMounted ? (
          <>
            {!msg.generating && msg.role === 'assistant' && (
              <MessageActionIcon
                testId={TestId.message.actionBarRetry}
                icon={IconReload}
                tooltip={generationLocked ? getSessionLockNotice('generating', t) : t('Reply Again')}
                onClick={handleMessageRetry}
                disabled={generationLocked && !isSmallScreen}
              />
            )}
            {canReplyBelow && msg.role !== 'assistant' && (
              <MessageActionIcon
                testId={TestId.message.actionBarRetryBelow}
                icon={IconArrowDown}
                tooltip={
                  replyBelowGate.allowed ? t('Reply Again Below') : getSessionLockNotice(replyBelowGate.reason, t)
                }
                disabled={!replyBelowGate.allowed}
                onClick={onGenerateMore}
              />
            )}
            {canEditMessage &&
              !msg.model?.startsWith('Chatbox-AI') &&
              !(msg.role === 'assistant' && props.sessionType === 'picture') && (
                <MessageActionIcon
                  testId={TestId.message.actionBarEdit}
                  icon={IconPencil}
                  tooltip={t('Edit')}
                  onClick={onEditClick}
                />
              )}
            {!(props.sessionType === 'picture' && msg.role === 'assistant') && (
              <MessageActionIcon
                testId={TestId.message.actionBarCopy}
                icon={IconCopy}
                tooltip={t('Copy')}
                onClick={onCopyMsg}
              />
            )}
            {!msg.generating &&
              msg.role === 'assistant' &&
              canSendFeedback &&
              (isSmallScreen ? (
                <ActionMenu
                  type="desktop"
                  position="top-start"
                  items={feedbackOptions.map((option) => ({
                    text: option.label,
                    testId: option.testId,
                    icon: msg.feedback === option.rating ? option.activeIcon : option.icon,
                    onClick: () => onFeedback(option.rating),
                  }))}
                  opened={feedbackMenuOpened}
                  onChange={setFeedbackMenuOpened}
                >
                  <MessageActionIcon
                    testId={TestId.message.actionBarFeedback}
                    icon={
                      feedbackOptions.find((option) => option.rating === msg.feedback)?.activeIcon ?? IconThumbUpDown
                    }
                    color={msg.feedback ? 'chatbox-brand' : 'chatbox-secondary'}
                    tooltip={t('Feedback')}
                  />
                </ActionMenu>
              ) : (
                feedbackOptions.map((option) => (
                  <MessageActionIcon
                    key={option.rating}
                    testId={option.testId}
                    icon={msg.feedback === option.rating ? option.activeIcon : option.icon}
                    color={msg.feedback === option.rating ? 'chatbox-brand' : 'chatbox-secondary'}
                    aria-pressed={msg.feedback === option.rating}
                    tooltip={option.label}
                    onClick={() => onFeedback(option.rating)}
                  />
                ))
              ))}
            {!msg.generating && props.sessionType === 'picture' && msg.role === 'assistant' && (
              <MessageActionIcon
                icon={IconPhotoPlus}
                tooltip={t('Generate More Images Below')}
                onClick={onGenerateMore}
              />
            )}
            <ActionMenu
              items={actionMenuItems}
              contentTestId={TestId.message.actionMenu}
              opened={actionMenuOpened}
              onChange={handleActionMenuChange}
            >
              <MessageActionIcon testId={TestId.message.actionMore} icon={IconDotsVertical} tooltip={t('More')} />
            </ActionMenu>
          </>
        ) : (
          <div aria-hidden className="flex" style={{ padding: 'calc(0.25rem * var(--mantine-scale))' }}>
            <ScalableIcon
              icon={IconDotsVertical}
              size={isSmallScreen ? 20 : ICON_SIZE.inline}
              strokeWidth={ICON_STROKE_WIDTH}
            />
          </div>
        )}
      </Flex>
    </Flex>
  )

  const compactHereModal = compactHereOpened && (
    <CompressionModal
      opened
      onClose={() => setCompactHereOpened(false)}
      session={{ id: sessionId }}
      targetMessageId={msg.id}
      targetPreview={clipMessageMenuPreview(getMessageText(msg))}
    />
  )

  const messageActions = (
    <>
      {actionButtons}
      {generatingActions}
    </>
  )

  // Without an avatar to carry the loader, a streaming reply shows a spinner where its details will appear.
  const generatingSpinner = msg.role === 'assistant' && showGenerating && !shouldShowAvatar && (
    <Loader
      size={12}
      aria-label={t('Generating...') as string}
      classNames={{ root: "after:content-[''] after:border-[2px]" }}
    />
  )
  const meta = (tipsElements || generatingSpinner || msg.steered) && (
    <Flex
      direction="column"
      gap={2}
      mt={isBubbleLayout ? 4 : 2}
      className={cn(isBubbleLayout ? 'px-1' : '')}
      align={isRightAlignedMessage ? 'flex-end' : 'flex-start'}
    >
      {tipsElements && (
        <Flex
          align="center"
          gap={4}
          wrap="wrap"
          justify={isRightAlignedMessage ? 'flex-end' : 'flex-start'}
          className="overflow-hidden"
        >
          {tipsElements}
        </Flex>
      )}
      {generatingSpinner}
      {msg.steered && (
        <Flex align="center" gap={4} justify={isRightAlignedMessage ? 'flex-end' : 'flex-start'}>
          <IconArrowUp size={11} className="text-[var(--mantine-color-chatbox-brand-filled)] flex-shrink-0" />
          <Text size="xs" c="chatbox-brand">
            {t('Interjected · seen by the model')}
          </Text>
        </Flex>
      )}
    </Flex>
  )

  if (msg.backgroundTask) {
    return <BackgroundTaskNotificationUI task={msg.backgroundTask} className={className} />
  }

  if (conversationRole) {
    const isUser = conversationRole === 'user'
    const forkControlsInset = getForkControlsInset(conversationRole, rowLayout, shouldShowAvatar, messageLayoutValue)
    const avatar = shouldShowAvatar && (
      <Box className="relative shrink-0" title={isUser || isSmallScreen ? undefined : getMessageHeaderTitle(header)}>
        {isUser ? (
          <UserAvatar
            size={rowLayout.avatarSize}
            avatarKey={userAvatarKey}
            onClick={() => navigateToSettings('/appearance')}
          />
        ) : (
          <AssistantAvatar
            size={rowLayout.avatarSize}
            avatarKey={assistantAvatarKey}
            picUrl={sessionPicUrl}
            sessionType={props.sessionType}
            aiProvider={msg.aiProvider}
            onClick={onClickAssistantAvatar}
          />
        )}
        {!isUser && showGenerating && (
          <Flex className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2">
            <Loader
              size={rowLayout.generatingLoaderSize}
              classNames={{ root: "after:content-[''] after:border-[2px]" }}
            />
          </Flex>
        )}
      </Box>
    )
    return (
      <Box
        data-testid={TestId.message.item}
        data-message-role={msg.role}
        {...{ [AutomationStateAttr.messageLayout]: messageLayoutValue }}
        ref={ref}
        onPointerEnter={mountActionButtons}
        onMouseEnter={mountActionButtons}
        id={props.id}
        key={msg.id}
        className={cn(
          'group/message',
          'msg-block',
          (isUser || isBubbleLayout) && 'bubble-msg',
          isUser && isBubbleLayout && 'bubble-user-msg',
          rowLayout.spansColumn && 'msg-spans-column',
          isSmallScreen ? 'pt-5' : 'pt-4 sm:pt-5',
          msg.generating ? 'rendering' : 'render-done',
          messageRoleClass,
          className,
          'w-full'
        )}
        sx={{
          paddingBottom: 0,
          paddingX: '1rem',
        }}
      >
        {forkSwitcher && (
          <Box
            mb="4px"
            data-fork-switcher
            style={{ paddingLeft: forkControlsInset.paddingLeft, paddingRight: forkControlsInset.paddingRight }}
          >
            <div style={{ maxWidth: forkControlsInset.maxWidth }}>{forkSwitcher}</div>
          </Box>
        )}
        <Flex
          justify={isRightAlignedMessage ? 'flex-end' : 'flex-start'}
          align="flex-start"
          gap={rowLayout.avatarGap}
          className="relative w-full min-w-0"
          style={
            isRightAlignedMessage
              ? { paddingLeft: rowLayout.userFarSideSpace }
              : { paddingRight: isUser ? rowLayout.userFarSideSpace : rowLayout.assistantFarSideSpace }
          }
        >
          {(isUser ? !isRightAlignedMessage : !rowLayout.assistantAvatarAbove) && avatar}
          <Flex
            direction="column"
            align={isRightAlignedMessage ? 'flex-end' : 'flex-start'}
            className={cn('relative min-w-0', !isUser && 'flex-1')}
            style={{ maxWidth: isUser ? rowLayout.userBubbleMaxWidth : rowLayout.assistantContentMaxWidth }}
          >
            {!isUser && rowLayout.assistantAvatarAbove && <div className="mb-1.5 flex">{avatar}</div>}
            {messageContent}
            {(msg.files || msg.links) && (
              <MessageAttachmentGrid
                files={msg.files}
                links={msg.links}
                align={isRightAlignedMessage ? 'end' : 'start'}
              />
            )}
            {meta}
            {isUser ? actionButtons : messageActions}
          </Flex>
          {isRightAlignedMessage && avatar}
        </Flex>
        {compactHereModal}
      </Box>
    )
  }

  return (
    <Box
      data-testid={TestId.message.item}
      data-message-role={msg.role}
      ref={ref}
      onPointerEnter={mountActionButtons}
      onMouseEnter={mountActionButtons}
      id={props.id}
      key={msg.id}
      className={cn(
        'group/message',
        'msg-block',
        isBubbleLayout ? 'bubble-msg' : '',
        'px-2 py-1.5',
        msg.generating ? 'rendering' : 'render-done',
        messageRoleClass,
        className,
        'w-full'
      )}
      sx={{
        paddingBottom: '0.1rem',
        paddingX: '1rem',
      }}
    >
      <Grid container wrap="nowrap" spacing={1.5} className="relative">
        {shouldShowAvatar && (
          <Grid item>
            <Box className="relative mt-1">
              {msg.role === 'system' && (
                <SystemAvatar sessionType={props.sessionType} onClick={onClickAssistantAvatar} />
              )}
            </Box>
          </Grid>
        )}
        <Grid item xs sm container sx={{ width: '0px', paddingRight: shouldShowAvatar ? '15px' : '0px' }}>
          <Grid item xs className="relative">
            {messageContent}
            {(msg.files || msg.links) && <MessageAttachmentGrid files={msg.files} links={msg.links} align="start" />}
            {meta}
            {messageActions}
          </Grid>
        </Grid>
      </Grid>
      {compactHereModal}
    </Box>
  )
}

export default memo(_Message)

export const MessageActionIcon = forwardRef<
  HTMLButtonElement,
  ActionIconProps & {
    tooltip?: string | null
    testId?: string
    iconClassName?: string
    onClick?: MouseEventHandler<HTMLButtonElement>
    icon: React.ElementType<IconProps>
  }
>(({ tooltip, icon, iconClassName, testId, ...props }, ref) => {
  const isSmallScreen = useIsSmallScreen()
  const actionIcon = (
    <ActionIcon
      ref={ref}
      variant="subtle"
      w="auto"
      h="auto"
      miw="auto"
      mih="auto"
      p={4}
      bd={0}
      color="chatbox-secondary"
      aria-label={tooltip ?? undefined}
      data-testid={testId}
      {...props}
    >
      <ScalableIcon
        icon={icon}
        size={isSmallScreen ? 20 : ICON_SIZE.inline}
        strokeWidth={ICON_STROKE_WIDTH}
        className={iconClassName}
      />
    </ActionIcon>
  )

  return tooltip ? (
    <Tooltip1 label={tooltip} openDelay={1000} withArrow>
      {actionIcon}
    </Tooltip1>
  ) : (
    actionIcon
  )
})
