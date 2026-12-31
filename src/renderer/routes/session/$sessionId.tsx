import { resolveSessionMode } from '@chatbox/core/session/mode-policy'
import { Box, Button } from '@mantine/core'
import { TestId } from '@shared/automation/testids'
import {
  type BuiltInBrowserFloatingPlacement,
  type BuiltInBrowserFloatingVerticalSnap,
  DEFAULT_BUILT_IN_BROWSER_FLOATING_PLACEMENT,
} from '@shared/built-in-browser'
import type { ComposerEnterAction } from '@shared/composer-enter-action'
import type { ModelProvider, SessionHeader } from '@shared/types'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import {
  type CSSProperties,
  type PointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import { useStore } from 'zustand'
import { JK_PAGE_NAMES } from '@/analytics/jk-events'
import { rendererApplication } from '@/app/renderer-application'
import type { BuiltInBrowserViewport } from '@/components/chat/BuiltInBrowserPanel'
import MessageList, { type MessageListRef } from '@/components/chat/MessageList'
import { getMessagePreviewText } from '@/components/chat/message-navigation-utils'
import { SessionPreparationStatus } from '@/components/chat/SessionPreparationStatus'
import { ChatboxWelcomeCard } from '@/components/common/ChatboxWelcomeCard'
import { ErrorBoundary } from '@/components/common/ErrorBoundary'
import InputBox, { type InputBoxPayload, type InputBoxRef } from '@/components/InputBox/InputBox'
import { contentColumnContainerClassName, paddedContentColumnClassName } from '@/components/layout/contentColumn'
import Header from '@/components/layout/Header'
import Page from '@/components/layout/Page'
import {
  clampFloatingChatHeight,
  FloatingChatHeightHandle,
  FullscreenChatBar,
} from '@/components/session/FullscreenChatBar'
import { MissingSessionActions } from '@/components/session/MissingSessionActions'
import { SessionRecoveryDetails } from '@/components/session/SessionRecoveryDetails'
import { SessionSheet } from '@/components/session/SessionSheet'
import { closeSessionPanel, SessionSidePanel } from '@/components/session/SessionSidePanel'
import { useGenerationStop } from '@/hooks/useGenerationStop'
import { useHomeWelcomeCardMode } from '@/hooks/useHomeWelcomeCardMode'
import { useIsSmallScreen } from '@/hooks/useScreenChange'
import { useSessionControls } from '@/hooks/useSessionLockState'
import { useSessionPresentation, useSessionTranscript } from '@/hooks/useSessionPresentation'
import { cn } from '@/lib/utils'
import { defaultSessionsForCN, defaultSessionsForEN } from '@/packages/initial_data'
import * as remote from '@/packages/remote'
import {
  sessionStartupRecovery,
  useSessionStartupGuard,
  useSessionStartupLoadTarget,
  useSessionStartupQueryFailure,
} from '@/packages/session-startup-recovery'
import platform from '@/platform'
import type { BuiltInBrowser } from '@/platform/interfaces'
import { showSessionArchiveUndo } from '@/presentation/session/session-archive-notification'
import { applyChatboxLicenseDefaultModelToSession } from '@/stores/defaultChatModel'
import { lastUsedModelStore } from '@/stores/lastUsedModelStore'
import { useSessionAgentMode } from '@/stores/session/agent-mode'
import { switchCurrentSession } from '@/stores/session/crud'
import { submitNewUserMessage } from '@/stores/session/messages'
import { startNewThread } from '@/stores/session/threads'
import { clearSessionSearchTarget, getSessionSearchTarget } from '@/stores/session-search-target'
import { clearSessionActivity, setOnScreenSession, useSessionActivity } from '@/stores/sessionActivityStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { add as addToast } from '@/stores/toastActions'
import { type FullscreenChatDockMode, uiStore, useUIStore } from '@/stores/uiStore'

export const Route = createFileRoute('/session/$sessionId')({
  component: SessionRouteWithErrorBoundary,
})

function SessionRouteWithErrorBoundary() {
  const { sessionId } = Route.useParams()
  return (
    <ErrorBoundary
      key={sessionId}
      name="session-route"
      onError={(error) => sessionStartupRecovery.fail(sessionId, error, 'render')}
    >
      <RouteComponent />
    </ErrorBoundary>
  )
}

const builtInTemplateSessionIds = new Set(
  [...defaultSessionsForEN, ...defaultSessionsForCN].map((session) => session.id)
)

function useFullscreenChatStatus(session: SessionHeader, latestMessageId?: string) {
  const controls = useSessionControls(session, session.id)
  const hasPendingAction = (controls.data?.pausedMessageIds?.length ?? 0) > 0
  const activity = useSessionActivity(session.id, hasPendingAction)
  const { message } = rendererApplication.sessionHooks.useSessionMessage(session.id, latestMessageId ?? null)
  const reply = message?.role === 'assistant' ? message : undefined
  const latestReplyPreview = useMemo(() => (reply ? getMessagePreviewText(reply).replace(/\s+/g, ' ') : ''), [reply])
  return {
    hasPendingAction,
    sessionActivity: activity === 'idle' && reply?.error ? ('failed' as const) : activity,
    latestReplyPreview,
  }
}

function SessionFullscreenChatBar({
  session,
  dockMode,
  latestMessageId,
  verticalSnap,
  onDockModeChange,
  onExitFullscreen,
  onHeaderPointerDown,
}: {
  session: SessionHeader
  dockMode: Exclude<FullscreenChatDockMode, 'input'>
  latestMessageId?: string
  verticalSnap?: BuiltInBrowserFloatingVerticalSnap
  onDockModeChange: (mode: FullscreenChatDockMode) => void
  onExitFullscreen: () => void
  onHeaderPointerDown?: (event: PointerEvent<HTMLDivElement>) => void
}) {
  const { hasPendingAction, sessionActivity } = useFullscreenChatStatus(session, latestMessageId)

  return (
    <FullscreenChatBar
      dockMode={dockMode}
      activity={sessionActivity}
      hasPendingAction={hasPendingAction}
      sessionTitle={session.name}
      verticalSnap={verticalSnap}
      onDockModeChange={onDockModeChange}
      onExitFullscreen={onExitFullscreen}
      onHeaderPointerDown={onHeaderPointerDown}
    />
  )
}

function SessionFloatingChatBridge({
  session,
  builtInBrowser,
  dockMode,
  browserViewport,
  placement,
  latestMessageId,
  draft,
  onDockModeChange,
  onExitFullscreen,
  onDraftFromOverlay,
  onSubmitFromOverlay,
  onStopGenerating,
  onPlacementChange,
}: {
  session: SessionHeader
  builtInBrowser: BuiltInBrowser
  dockMode: FullscreenChatDockMode
  browserViewport: BuiltInBrowserViewport | null
  placement: BuiltInBrowserFloatingPlacement
  latestMessageId?: string
  draft: string
  onDockModeChange: (mode: FullscreenChatDockMode) => void
  onExitFullscreen: () => void
  onDraftFromOverlay: (text: string) => void
  onSubmitFromOverlay: (text: string, action: ComposerEnterAction) => void
  onStopGenerating: () => void
  onPlacementChange: (next: BuiltInBrowserFloatingPlacement) => void
}) {
  const { t } = useTranslation()
  const shortcuts = useSettingsStore((state) => state.shortcuts)
  const realTheme = useUIStore((s) => s.realTheme)
  const { hasPendingAction, sessionActivity, latestReplyPreview } = useFullscreenChatStatus(session, latestMessageId)

  const statusText = hasPendingAction
    ? t('Waiting for approval')
    : sessionActivity === 'generating'
      ? latestReplyPreview || t('Generating...')
      : sessionActivity === 'failed'
        ? t('Generation Failed')
        : latestReplyPreview || t('Show chat messages')

  const showNativeFloating = dockMode === 'input' && Boolean(browserViewport?.visible)

  useEffect(() => {
    if (!builtInBrowser.setFloatingChat) return
    if (!showNativeFloating || !browserViewport) {
      void builtInBrowser.setFloatingChat({ visible: false }).catch(() => undefined)
      return
    }
    const accentColor =
      typeof window !== 'undefined'
        ? window.getComputedStyle(document.documentElement).getPropertyValue('--chatbox-brand').trim()
        : ''
    void builtInBrowser
      .setFloatingChat({
        visible: true,
        bounds: browserViewport.bounds,
        placement,
        theme: realTheme === 'dark' ? 'dark' : 'light',
        accentColor,
        activity: sessionActivity,
        hasPendingAction,
        isGenerating: sessionActivity === 'generating',
        verticalSnap: placement.verticalSnap,
        statusText,
        placeholder: t('Type your question here...') || '',
        draft,
        shortcuts: {
          inputBoxSendMessage: shortcuts.inputBoxSendMessage,
          inputBoxSendMessageWithoutResponse: shortcuts.inputBoxSendMessageWithoutResponse,
        },
        labels: {
          expandPanel: t('Show chat messages'),
          enlargePanel: t('Enlarge chat panel'),
          splitLayout: t('Side-by-side layout'),
          send: t('Send'),
          stop: t('Stop'),
        },
      })
      .catch(() => undefined)
  }, [
    builtInBrowser,
    showNativeFloating,
    browserViewport,
    placement,
    realTheme,
    shortcuts,
    sessionActivity,
    hasPendingAction,
    statusText,
    draft,
    t,
  ])

  useEffect(() => {
    return () => {
      void builtInBrowser.setFloatingChat?.({ visible: false }).catch(() => undefined)
    }
  }, [builtInBrowser])

  useEffect(() => {
    if (!builtInBrowser.onFloatingChatAction) return
    return builtInBrowser.onFloatingChatAction((action) => {
      if (action.kind === 'open-panel') {
        onDockModeChange('panel')
      } else if (action.kind === 'open-expanded') {
        onDockModeChange('expanded')
      } else if (action.kind === 'split-layout') {
        onExitFullscreen()
      } else if (action.kind === 'draft-change') {
        onDraftFromOverlay(action.text)
      } else if (action.kind === 'submit') {
        onSubmitFromOverlay(action.text, action.action)
      } else if (action.kind === 'stop') {
        onStopGenerating()
      } else if (action.kind === 'placement-change') {
        onPlacementChange(action.placement)
      }
    })
  }, [
    builtInBrowser,
    onDockModeChange,
    onExitFullscreen,
    onDraftFromOverlay,
    onSubmitFromOverlay,
    onStopGenerating,
    onPlacementChange,
  ])

  return null
}

const FLOATING_PANEL_MARGIN = 24
const FLOATING_PANEL_MIN_WIDTH = 360
const FLOATING_PANEL_EDGE_SNAP_PX = 20

function clampFloatingValue(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function RouteComponent() {
  const { t } = useTranslation()
  const { sessionId: currentSessionId } = Route.useParams()
  const navigate = useNavigate()
  const sessionLoadTarget = useSessionStartupLoadTarget(currentSessionId)
  const recovering = sessionLoadTarget === null
  const {
    header: currentSession,
    read: headerRead,
    isFetching,
    isError,
    error,
  } = useSessionPresentation(sessionLoadTarget)
  useSessionStartupQueryFailure(currentSessionId, sessionLoadTarget, isError && !currentSession, error)
  const sessionLoadSettled = currentSession?.id === currentSessionId || (!isFetching && !isError)
  useSessionStartupGuard(currentSessionId, sessionLoadSettled, recovering)
  const messageListRef = useRef<MessageListRef>(null)
  const [transcriptScrollbarWidth, setTranscriptScrollbarWidth] = useState(0)
  const [pendingSendScroll, setPendingSendScroll] = useState<{
    messageId: string
    stillFollowing: () => boolean
  } | null>(null)
  useEffect(() => {
    if (pendingSendScroll && headerRead?.summary.lastUserMessageId === pendingSendScroll.messageId) {
      if (pendingSendScroll.stillFollowing()) messageListRef.current?.scrollToBottom()
      setPendingSendScroll(null)
    }
  }, [pendingSendScroll, headerRead?.summary.lastUserMessageId])
  const [searchTarget] = useState(() => getSessionSearchTarget(currentSessionId))
  const initialOrigin = useMemo(
    () => (searchTarget ? { messageId: searchTarget.messageId } : ('tail' as const)),
    [searchTarget]
  )
  const transcript = useSessionTranscript(sessionLoadTarget, initialOrigin)
  useEffect(() => {
    if (searchTarget) clearSessionSearchTarget(searchTarget)
  }, [searchTarget])
  const licenseKey = useSettingsStore((s) => s.licenseKey)
  const licenseDetail = useSettingsStore((s) => s.licenseDetail)
  const licensePlanName = useSettingsStore((s) => s.licensePlanName)
  const hasExpiredLicense = useSettingsStore((s) => s.hasExpiredLicense)
  const autoScrollNewMessagesToTop = useSettingsStore((s) => s.autoScrollNewMessagesToTop)
  const defaultPanelWidthPercent = useSettingsStore((s) => (s.messageLayout === 'bubble' ? 45 : 36))
  const widthFull = useUIStore((s) => s.widthFull)
  const isSmallScreen = useIsSmallScreen()
  const setLastUsedChatModel = useStore(lastUsedModelStore, (state) => state.setChatModel)
  const isWorkMode = resolveSessionMode(useSessionAgentMode(currentSessionId).value) === 'work'
  const builtInBrowser = useMemo(
    () => (!isSmallScreen && isWorkMode ? platform.builtInBrowser?.forSession(currentSessionId) : undefined),
    [isSmallScreen, isWorkMode, currentSessionId]
  )
  const sessionPanel = useUIStore((s) => s.sessionPanels[currentSessionId])
  const storedFloatingPlacement = useUIStore((s) => s.floatingChatPlacement)
  const floatingChatPlacement =
    storedFloatingPlacement && typeof storedFloatingPlacement === 'object'
      ? storedFloatingPlacement
      : DEFAULT_BUILT_IN_BROWSER_FLOATING_PLACEMENT
  const isBrowserFullscreen = Boolean(
    builtInBrowser && sessionPanel?.open && sessionPanel.tab === 'web' && sessionPanel.browserFullscreen
  )
  const fullscreenChatDock: FullscreenChatDockMode = sessionPanel?.fullscreenChatDock ?? 'input'
  const isFloatingPanelOpen =
    isBrowserFullscreen && (fullscreenChatDock === 'panel' || fullscreenChatDock === 'expanded')
  const isCompactFloatingPanel = isBrowserFullscreen && fullscreenChatDock === 'panel'
  const sessionContainerRef = useRef<HTMLDivElement>(null)
  const inputBoxRef = useRef<InputBoxRef>(null)
  const [floatingDraft, setFloatingDraft] = useState('')
  const [browserViewport, setBrowserViewport] = useState<BuiltInBrowserViewport | null>(null)
  const [containerBox, setContainerBox] = useState<{ width: number; height: number; top: number }>({
    width: 0,
    height: 0,
    top: 0,
  })
  const [panelHeight, setPanelHeight] = useState<number>()
  const [expandedHeight, setExpandedHeight] = useState<number>()
  const [panelTopOffset, setPanelTopOffset] = useState(0)
  const [livePanelRect, setLivePanelRect] = useState<{ left: number; top: number; width: number } | null>(null)

  useLayoutEffect(() => {
    if (!isFloatingPanelOpen) {
      setLivePanelRect(null)
      return
    }
    const container = sessionContainerRef.current
    if (!container) return
    const measure = () => {
      const rect = container.getBoundingClientRect()
      setContainerBox((prev) =>
        prev.width === rect.width && prev.height === rect.height && prev.top === rect.top
          ? prev
          : { width: rect.width, height: rect.height, top: rect.top }
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [isFloatingPanelOpen])

  const handleBrowserViewportChange = useCallback((next: BuiltInBrowserViewport | null) => {
    setBrowserViewport((prev) => {
      if (prev === next) return prev
      if (
        prev &&
        next &&
        prev.visible === next.visible &&
        prev.bounds.x === next.bounds.x &&
        prev.bounds.y === next.bounds.y &&
        prev.bounds.width === next.bounds.width &&
        prev.bounds.height === next.bounds.height
      ) {
        return prev
      }
      return next
    })
  }, [])

  const handleExitBrowserFullscreen = useCallback(() => {
    uiStore.getState().setBrowserFullscreen(currentSessionId, false)
  }, [currentSessionId])

  const handleDraftFromOverlay = useCallback((text: string) => {
    setFloatingDraft(text)
    inputBoxRef.current?.setInput?.(text)
  }, [])

  const handleSubmitFromOverlay = useCallback(
    (text: string, action: ComposerEnterAction) => {
      inputBoxRef.current?.submitInput?.(text, action)
      uiStore.getState().setFullscreenChatDock(currentSessionId, 'panel')
    },
    [currentSessionId]
  )

  const handleFloatingPlacementChange = useCallback((next: BuiltInBrowserFloatingPlacement) => {
    setPanelTopOffset(0)
    uiStore.getState().setFloatingChatPlacement(next)
  }, [])

  const floatingPanelLayout = useMemo(() => {
    if (!isCompactFloatingPanel || containerBox.width <= 0 || containerBox.height <= 0) return null
    const topInset = Math.max(
      FLOATING_PANEL_MARGIN,
      browserViewport
        ? Math.round(browserViewport.bounds.y - containerBox.top) + FLOATING_PANEL_MARGIN
        : FLOATING_PANEL_MARGIN
    )
    const availableWidth = Math.max(240, Math.floor(containerBox.width - FLOATING_PANEL_MARGIN * 2))
    const minWidth = Math.min(availableWidth, FLOATING_PANEL_MIN_WIDTH)
    const maxWidth = Math.min(availableWidth, Math.max(960, Math.round(containerBox.width * 0.85)))
    const defaultWidth = Math.min(
      availableWidth,
      Math.min(684, Math.max(450, Math.round((containerBox.width * defaultPanelWidthPercent) / 100)))
    )
    const width =
      floatingChatPlacement.customWidth !== null
        ? clampFloatingValue(Math.round(floatingChatPlacement.customWidth), minWidth, maxWidth)
        : defaultWidth
    const maxHeight = Math.max(1, Math.floor(containerBox.height - topInset - FLOATING_PANEL_MARGIN))
    const height = clampFloatingChatHeight(
      panelHeight ?? Math.min(780, Math.max(540, Math.round(containerBox.height * 0.74))),
      maxHeight
    )
    const minLeft = FLOATING_PANEL_MARGIN
    const maxLeft = Math.max(minLeft, Math.round(containerBox.width - width - FLOATING_PANEL_MARGIN))
    const left = Math.round(
      minLeft + (maxLeft - minLeft) * clampFloatingValue(floatingChatPlacement.horizontalRatio, 0, 1)
    )
    const topY = topInset
    const bottomY = Math.max(topY, Math.round(containerBox.height - height - FLOATING_PANEL_MARGIN))
    const top = floatingChatPlacement.verticalSnap === 'top' ? Math.min(topY + panelTopOffset, bottomY) : bottomY
    return { left, top, width, height, topY, bottomY, minLeft, maxLeft, minWidth, maxWidth }
  }, [
    isCompactFloatingPanel,
    containerBox,
    browserViewport,
    floatingChatPlacement,
    defaultPanelWidthPercent,
    panelHeight,
    panelTopOffset,
  ])

  const expandedFloatingDialogRect = useMemo(() => {
    if (
      !isFloatingPanelOpen ||
      fullscreenChatDock !== 'expanded' ||
      containerBox.width <= 0 ||
      containerBox.height <= 0
    )
      return null
    const availableWidth = Math.max(240, Math.floor(containerBox.width - 40))
    const width = Math.min(availableWidth, Math.min(1152, Math.max(774, Math.round(containerBox.width * 0.684))))
    const availableHeight = Math.max(1, Math.floor(containerBox.height - 16 - FLOATING_PANEL_MARGIN))
    const height = clampFloatingChatHeight(
      expandedHeight ?? Math.min(920, Math.max(640, Math.round(containerBox.height * 0.88))),
      availableHeight
    )
    const left = Math.max(20, Math.round((containerBox.width - width) / 2))
    const top = Math.max(16, Math.round(containerBox.height - height - FLOATING_PANEL_MARGIN))
    return { left, top, width, height }
  }, [isFloatingPanelOpen, fullscreenChatDock, containerBox, expandedHeight])

  const activeFloatingRect =
    fullscreenChatDock === 'expanded'
      ? expandedFloatingDialogRect
      : floatingPanelLayout
        ? {
            left: (livePanelRect ?? floatingPanelLayout).left,
            top: (livePanelRect ?? floatingPanelLayout).top,
            width: (livePanelRect ?? floatingPanelLayout).width,
            height: floatingPanelLayout.height,
          }
        : null

  const handleFloatingPanelHeaderPointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || !floatingPanelLayout) return
      if (event.target instanceof Element && event.target.closest('button')) return
      const handle = event.currentTarget
      const pointerId = event.pointerId
      const startX = event.clientX
      const startY = event.clientY
      const anchor = floatingPanelLayout
      let dragging = false
      let latest = { left: anchor.left, top: anchor.top, width: anchor.width }
      const onMove = (move: globalThis.PointerEvent) => {
        if (move.pointerId !== pointerId) return
        const dx = move.clientX - startX
        const dy = move.clientY - startY
        if (!dragging) {
          if (Math.hypot(dx, dy) < 4) return
          dragging = true
          try {
            handle.setPointerCapture(pointerId)
          } catch {}
        }
        latest = {
          left: clampFloatingValue(Math.round(anchor.left + dx), anchor.minLeft, anchor.maxLeft),
          top: clampFloatingValue(Math.round(anchor.top + dy), anchor.topY, anchor.bottomY),
          width: anchor.width,
        }
        setLivePanelRect(latest)
      }
      const finish = (endEvent: globalThis.PointerEvent) => {
        if (endEvent.pointerId !== pointerId) return
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', finish)
        window.removeEventListener('pointercancel', finish)
        if (!dragging) return
        try {
          handle.releasePointerCapture(pointerId)
        } catch {}
        const midY = (anchor.topY + anchor.bottomY + anchor.height) / 2
        const verticalSnap = latest.top + anchor.height / 2 < midY ? 'top' : 'bottom'
        const spanX = anchor.maxLeft - anchor.minLeft
        let horizontalRatio = 1
        if (spanX > 0) {
          if (latest.left - anchor.minLeft <= FLOATING_PANEL_EDGE_SNAP_PX) horizontalRatio = 0
          else if (anchor.maxLeft - latest.left <= FLOATING_PANEL_EDGE_SNAP_PX) horizontalRatio = 1
          else horizontalRatio = clampFloatingValue((latest.left - anchor.minLeft) / spanX, 0, 1)
        }
        setLivePanelRect(null)
        setPanelTopOffset(0)
        uiStore.getState().setFloatingChatPlacement({ verticalSnap, horizontalRatio })
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', finish)
      window.addEventListener('pointercancel', finish)
    },
    [floatingPanelLayout]
  )

  const startFloatingPanelResize = useCallback(
    (edge: 'left' | 'right') => (event: PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || !floatingPanelLayout) return
      event.preventDefault()
      event.stopPropagation()
      const handle = event.currentTarget
      const pointerId = event.pointerId
      const startX = event.clientX
      const anchor = floatingPanelLayout
      const containerRight = Math.round(containerBox.width - FLOATING_PANEL_MARGIN)
      const anchorRight = anchor.left + anchor.width
      let latest = { left: anchor.left, top: anchor.top, width: anchor.width }
      try {
        handle.setPointerCapture(pointerId)
      } catch {}
      const onMove = (move: globalThis.PointerEvent) => {
        const dx = move.clientX - startX
        if (edge === 'left') {
          const maxFromRight = Math.max(anchor.minWidth, Math.min(anchor.maxWidth, anchorRight - anchor.minLeft))
          const width = clampFloatingValue(Math.round(anchor.width - dx), anchor.minWidth, maxFromRight)
          latest = { left: anchorRight - width, top: anchor.top, width }
        } else {
          const maxFromLeft = Math.max(anchor.minWidth, Math.min(anchor.maxWidth, containerRight - anchor.left))
          const width = clampFloatingValue(Math.round(anchor.width + dx), anchor.minWidth, maxFromLeft)
          latest = { left: anchor.left, top: anchor.top, width }
        }
        setLivePanelRect(latest)
      }
      const finish = () => {
        handle.removeEventListener('pointermove', onMove)
        handle.removeEventListener('pointerup', finish)
        handle.removeEventListener('pointercancel', finish)
        try {
          handle.releasePointerCapture(pointerId)
        } catch {}
        setLivePanelRect(null)
        if (latest.width === anchor.width) return
        const nextMaxLeft = Math.max(
          anchor.minLeft,
          Math.round(containerBox.width - latest.width - FLOATING_PANEL_MARGIN)
        )
        const spanX = nextMaxLeft - anchor.minLeft
        const horizontalRatio = spanX > 0 ? clampFloatingValue((latest.left - anchor.minLeft) / spanX, 0, 1) : 1
        uiStore.getState().setFloatingChatPlacement({
          customWidth: latest.width,
          horizontalRatio,
        })
      }
      handle.addEventListener('pointermove', onMove)
      handle.addEventListener('pointerup', finish)
      handle.addEventListener('pointercancel', finish)
    },
    [floatingPanelLayout, containerBox.width]
  )

  useLayoutEffect(() => {
    if (!isBrowserFullscreen) return
    setFloatingDraft(inputBoxRef.current?.getInput?.() ?? '')
    uiStore.getState().collapseSidebarForBrowserFullscreen(currentSessionId)
    return () => {
      uiStore.getState().restoreSidebarAfterBrowserFullscreen(currentSessionId)
    }
  }, [currentSessionId, isBrowserFullscreen])

  const handleFullscreenDockModeChange = useCallback(
    (mode: FullscreenChatDockMode) => {
      uiStore.getState().setFullscreenChatDock(currentSessionId, mode)
    },
    [currentSessionId]
  )

  useEffect(() => {
    if (!isFloatingPanelOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      const nestedOverlayOpen = Array.from(
        document.querySelectorAll('[role="dialog"], [role="menu"], [role="listbox"], .mantine-Popover-dropdown')
      ).some((element) => element.checkVisibility?.({ visibilityProperty: true }))
      if (nestedOverlayOpen) return
      event.preventDefault()
      handleFullscreenDockModeChange('input')
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isFloatingPanelOpen, handleFullscreenDockModeChange])

  useEffect(() => {
    setOnScreenSession(currentSessionId)
    clearSessionActivity(currentSessionId)
    return () => setOnScreenSession(null)
  }, [currentSessionId])

  const welcomeCardMode = useHomeWelcomeCardMode()

  const shouldShowTemplateWelcomeCard = useMemo(
    () => Boolean(currentSession && builtInTemplateSessionIds.has(currentSession.id) && welcomeCardMode !== 'none'),
    [currentSession, welcomeCardMode]
  )
  const currentSessionWithDefaultModel = useMemo(() => {
    if (!currentSession || !builtInTemplateSessionIds.has(currentSession.id)) {
      return currentSession
    }
    return applyChatboxLicenseDefaultModelToSession(currentSession, {
      licenseKey,
      hasExpiredLicense,
      licenseDetail,
      licensePlanName,
    })
  }, [currentSession, hasExpiredLicense, licenseDetail, licenseKey, licensePlanName])
  const goHome = useCallback(() => {
    navigate({ to: '/', replace: true })
  }, [navigate])

  // currentSession变化时（包括session settings变化），存下当前的settings作为新Session的默认值
  useEffect(() => {
    if (currentSession) {
      if (currentSession.type === 'chat' && currentSession.settings) {
        const { provider, modelId } = currentSession.settings
        if (provider && modelId) {
          setLastUsedChatModel(provider, modelId)
        }
      }
    }
  }, [currentSession?.settings, currentSession?.type, currentSession, setLastUsedChatModel])

  useEffect(() => {
    if (!currentSession || !currentSessionWithDefaultModel || currentSessionWithDefaultModel === currentSession) {
      return
    }
    void rendererApplication.sessions.updateSessionHeader(currentSession.id, {
      settings: currentSessionWithDefaultModel.settings,
    })
  }, [currentSession, currentSessionWithDefaultModel])

  const onSelectModel = useCallback(
    (provider: ModelProvider, modelId: string) => {
      if (!currentSession) {
        return
      }
      void rendererApplication.sessions.updateSessionHeader(currentSession.id, {
        settings: {
          ...(currentSession.settings || {}),
          provider,
          modelId,
        },
      })
    },
    [currentSession]
  )

  const onStartNewThread = useCallback(async () => {
    if (!currentSession) return
    const rollback = await startNewThread(currentSession.id)
    if (!rollback) return
    if (currentSession.copilotId) {
      void remote
        .recordCopilotUsage({ id: currentSession.copilotId, action: 'create_thread' })
        .catch((error) => console.warn('[recordCopilotUsage] failed', error))
    }
    return rollback
  }, [currentSession])

  const onSubmit = useCallback(
    async ({ constructedMessage, needGenerating = true, onUserMessageReady }: InputBoxPayload) => {
      const submittedList = messageListRef.current
      submittedList?.setIsNewMessage(autoScrollNewMessagesToTop)
      // Read the intent before any await: sending from the tail (or right after asking for it), or from anywhere on
      // a mobile layout, follows the new turn; sending while reading history on a wide layout keeps the position.
      const stillFollowing = autoScrollNewMessagesToTop ? null : (submittedList?.captureSendFollow() ?? null)

      if (!currentSession) {
        return
      }
      if (currentSessionWithDefaultModel && currentSessionWithDefaultModel !== currentSession) {
        await rendererApplication.sessions.updateSessionHeader(currentSession.id, {
          settings: currentSessionWithDefaultModel.settings,
        })
      }

      if (currentSession.copilotId) {
        void remote
          .recordCopilotUsage({ id: currentSession.copilotId, action: 'create_message' })
          .catch((error) => console.warn('[recordCopilotUsage] failed', error))
      }

      await submitNewUserMessage(currentSession.id, {
        newUserMsg: constructedMessage,
        needGenerating,
        onUserMessageReady: () => {
          onUserMessageReady?.()
          if (stillFollowing && messageListRef.current === submittedList) {
            setPendingSendScroll({ messageId: constructedMessage.id, stillFollowing })
          }
        },
      })
    },
    [autoScrollNewMessagesToTop, currentSession, currentSessionWithDefaultModel]
  )

  const onClickSessionSettings = useCallback(() => {
    if (!currentSession) {
      return false
    }
    const state = uiStore.getState()
    const current = state.sessionPanels[currentSession.id]
    if (current?.open && current.tab === 'settings') closeSessionPanel(currentSession.id)
    else state.openSessionPanel(currentSession.id, 'settings')
    return true
  }, [currentSession])

  const { requestStop: onStopGenerating, status: stopGenerationStatus } = useGenerationStop(currentSession?.id)

  const model = useMemo(() => {
    if (!currentSessionWithDefaultModel?.settings?.modelId || !currentSessionWithDefaultModel?.settings?.provider) {
      return undefined
    }
    return {
      provider: currentSessionWithDefaultModel.settings.provider,
      modelId: currentSessionWithDefaultModel.settings.modelId,
    }
  }, [currentSessionWithDefaultModel?.settings?.provider, currentSessionWithDefaultModel?.settings?.modelId])

  const onArchiveBrokenSession = useCallback(async () => {
    try {
      await rendererApplication.sessions.archiveSessionWithoutLoading(currentSessionId)
      sessionStartupRecovery.completeArchive(currentSessionId)
      showSessionArchiveUndo({
        t,
        restore: () => rendererApplication.sessions.restoreSessionWithoutLoading(currentSessionId),
        openSession: () => switchCurrentSession(currentSessionId),
      })
      goHome()
    } catch (error) {
      console.error('Failed to archive session:', error)
      addToast(t('Failed to archive this chat. Try again or return to the chat list.'))
    }
  }, [currentSessionId, goHome, t])

  if (recovering) {
    return (
      <Page title="">
        <div className="flex flex-1 flex-col items-center justify-center min-h-[60vh] px-6 text-center">
          <div className="text-2xl font-semibold mb-3">{t('This chat failed to open')}</div>
          <div className="text-chatbox-tint-secondary mb-6 max-w-md">
            {t(
              'The last time this chat opened, the app had to stop loading it. You can go back to the chat list, archive it, or try again.'
            )}
          </div>
          <div className="flex flex-col sm:flex-row gap-3">
            <Button variant="outline" onClick={goHome}>
              {t('Back to HomePage')}
            </Button>
            <Button variant="outline" onClick={() => void onArchiveBrokenSession()}>
              {t('Archive')}
            </Button>
            <Button onClick={() => sessionStartupRecovery.retry(currentSessionId)}>{t('Try Again')}</Button>
          </div>
          <SessionRecoveryDetails sessionId={currentSessionId} />
        </div>
      </Page>
    )
  }

  const chatSurfaceStyle: CSSProperties & { '--chatbox-composer-scrollbar-width': string } = {
    ...(activeFloatingRect ??
      (isCompactFloatingPanel
        ? {
            width: `min(calc(100% - ${FLOATING_PANEL_MARGIN * 2}px), clamp(450px, ${defaultPanelWidthPercent}%, 684px))`,
          }
        : undefined)),
    '--chatbox-composer-scrollbar-width': `${transcriptScrollbarWidth}px`,
  }

  return currentSession ? (
    <div
      ref={sessionContainerRef}
      className={cn('relative flex h-full', isBrowserFullscreen ? 'flex-col' : 'flex-row')}
    >
      <div
        key="session-chat-surface"
        data-native-view-overlay={isFloatingPanelOpen ? '' : undefined}
        className={cn(
          'flex min-w-0 flex-col',
          isFloatingPanelOpen
            ? cn(
                'absolute z-30 min-h-0 overflow-hidden rounded-2xl border border-solid bg-chatbox-background-primary',
                livePanelRect ? 'border-chatbox-border-brand' : 'border-chatbox-border-primary',
                floatingChatPlacement.verticalSnap === 'top'
                  ? 'chatbox-floating-panel-in-top'
                  : 'chatbox-floating-panel-in-bottom',
                activeFloatingRect
                  ? !livePanelRect && 'chatbox-floating-panel-morph'
                  : fullscreenChatDock === 'expanded'
                    ? 'inset-x-0 bottom-6 mx-auto h-[min(calc(100%-32px),clamp(640px,88%,920px))] w-[min(calc(100%-40px),clamp(774px,68.4%,1152px))]'
                    : 'right-6 bottom-6 h-[min(calc(100%-64px),clamp(540px,74%,780px))]'
              )
            : isBrowserFullscreen
              ? 'hidden'
              : 'relative flex-1 h-full',
          contentColumnContainerClassName(widthFull),
          !isSmallScreen && '[--chatbox-transcript-inline-inset:28px]'
        )}
        style={chatSurfaceStyle}
      >
        {isFloatingPanelOpen && activeFloatingRect && (
          <FloatingChatHeightHandle
            height={activeFloatingRect.height}
            maxHeight={activeFloatingRect.top + activeFloatingRect.height - (floatingPanelLayout?.topY ?? 16)}
            onResize={(height) => {
              if (fullscreenChatDock === 'expanded') {
                setExpandedHeight(height)
              } else if (floatingPanelLayout) {
                setPanelHeight(height)
                if (floatingChatPlacement.verticalSnap === 'top') {
                  setPanelTopOffset(
                    floatingPanelLayout.top + floatingPanelLayout.height - height - floatingPanelLayout.topY
                  )
                }
              }
            }}
          />
        )}
        {isCompactFloatingPanel && (
          <>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label={t('Resize panel') ?? undefined}
              data-testid="session-panel-fullscreen-chat-resize-left"
              onPointerDown={startFloatingPanelResize('left')}
              onDoubleClick={() => uiStore.getState().setFloatingChatPlacement({ customWidth: null })}
              className="group/edge absolute inset-y-4 left-0 z-20 flex w-2.5 cursor-ew-resize items-center justify-start"
            >
              <span className="h-14 w-[3px] scale-y-50 rounded-full bg-chatbox-border-brand opacity-0 transition-[opacity,transform] duration-150 ease-out group-hover/edge:scale-y-100 group-hover/edge:opacity-90" />
            </div>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label={t('Resize panel') ?? undefined}
              data-testid="session-panel-fullscreen-chat-resize-right"
              onPointerDown={startFloatingPanelResize('right')}
              onDoubleClick={() => uiStore.getState().setFloatingChatPlacement({ customWidth: null })}
              className="group/edge absolute inset-y-4 right-0 z-20 flex w-2.5 cursor-ew-resize items-center justify-end"
            >
              <span className="h-14 w-[3px] scale-y-50 rounded-full bg-chatbox-border-brand opacity-0 transition-[opacity,transform] duration-150 ease-out group-hover/edge:scale-y-100 group-hover/edge:opacity-90" />
            </div>
          </>
        )}
        <Header session={currentSession} />
        {isFloatingPanelOpen && (
          <SessionFullscreenChatBar
            session={currentSession}
            dockMode={fullscreenChatDock}
            latestMessageId={headerRead?.summary.lastConversationMessageId}
            verticalSnap={floatingChatPlacement.verticalSnap}
            onDockModeChange={handleFullscreenDockModeChange}
            onExitFullscreen={handleExitBrowserFullscreen}
            onHeaderPointerDown={isCompactFloatingPanel ? handleFloatingPanelHeaderPointerDown : undefined}
          />
        )}
        {(!isBrowserFullscreen || isFloatingPanelOpen) && (
          <MessageList
            ref={messageListRef}
            key={`message-list${currentSessionId}`}
            headerRead={headerRead!}
            transcript={transcript}
            onScrollbarWidthChange={setTranscriptScrollbarWidth}
            className={cn(!isSmallScreen && 'pt-[2px]', isFloatingPanelOpen && 'min-h-0 flex-1')}
          />
        )}

        <Box
          className={cn(
            'relative',
            !isSmallScreen &&
              'mx-auto w-full max-w-[calc(100%_-_2_*_(var(--chatbox-transcript-inline-inset)_+_var(--chatbox-composer-scrollbar-width,0px)))]',
            isFloatingPanelOpen && 'max-h-[75%] w-full shrink-0 overflow-y-auto'
          )}
        >
          {!isBrowserFullscreen && shouldShowTemplateWelcomeCard && (
            // absolute — taken out of flow, doesn't affect layout of siblings
            // bottom: '100%' — positioned right above the parent box's top edge (like a tooltip anchoring upward)
            <Box className="pointer-events-none absolute left-0 right-0 z-10" style={{ bottom: '100%' }} mb="sm">
              <Box className={paddedContentColumnClassName(widthFull)}>
                <ChatboxWelcomeCard
                  mode={welcomeCardMode}
                  pageName={JK_PAGE_NAMES.CHAT_PAGE}
                  className="pointer-events-auto w-full"
                />
              </Box>
            </Box>
          )}

          {/* <ScrollButtons /> */}
          <ErrorBoundary name="session-inputbox">
            <InputBox
              ref={inputBoxRef}
              key={`input-box${currentSession.id}`}
              sessionId={currentSession.id}
              sessionType={currentSession.type}
              compact={isBrowserFullscreen}
              onDraftChange={isBrowserFullscreen ? setFloatingDraft : undefined}
              tokenEstimationEnabled={transcript.firstWindowReady}
              model={model}
              onStartNewThread={onStartNewThread}
              onSelectModel={onSelectModel}
              onClickSessionSettings={onClickSessionSettings}
              onSubmit={onSubmit}
              onStopGenerating={onStopGenerating}
              stopGenerationStatus={stopGenerationStatus}
            />
          </ErrorBoundary>
        </Box>
      </div>
      {isSmallScreen ? (
        <SessionSheet session={currentSession} sessionId={currentSessionId} />
      ) : (
        <SessionSidePanel
          key={currentSessionId}
          session={currentSession}
          builtInBrowser={builtInBrowser}
          onBrowserViewportChange={handleBrowserViewportChange}
        />
      )}
      {isBrowserFullscreen && builtInBrowser && (
        <SessionFloatingChatBridge
          session={currentSession}
          builtInBrowser={builtInBrowser}
          dockMode={fullscreenChatDock}
          browserViewport={browserViewport}
          placement={floatingChatPlacement}
          latestMessageId={headerRead?.summary.lastConversationMessageId}
          draft={floatingDraft}
          onDockModeChange={handleFullscreenDockModeChange}
          onExitFullscreen={handleExitBrowserFullscreen}
          onDraftFromOverlay={handleDraftFromOverlay}
          onSubmitFromOverlay={handleSubmitFromOverlay}
          onStopGenerating={onStopGenerating}
          onPlacementChange={handleFloatingPlacementChange}
        />
      )}
      {isFloatingPanelOpen && (
        <button
          type="button"
          tabIndex={-1}
          aria-label={t('Hide chat messages') ?? undefined}
          data-testid={TestId.sessionPanel.fullscreenChatBackdrop}
          data-native-view-overlay=""
          className={cn(
            'chatbox-floating-backdrop-in absolute inset-0 z-20 cursor-default border-0 bg-chatbox-background-mask-overlay',
            fullscreenChatDock === 'expanded' ? 'opacity-35 backdrop-blur-[1px]' : 'opacity-20'
          )}
          onClick={() => handleFullscreenDockModeChange('input')}
        />
      )}
    </div>
  ) : transcript.preparation?.phase === 'running' ? (
    // Converting a conversation from before row storage happens before its header can be read.
    <div className="flex h-full flex-1 items-center justify-center px-md">
      <SessionPreparationStatus />
    </div>
  ) : (
    !isFetching && (
      <Page title="">
        <div className="flex flex-1 flex-col items-center justify-center min-h-[60vh]">
          <div className="text-2xl font-semibold text-gray-700 mb-4">{t('Conversation not found')}</div>
          {isError ? (
            <Button variant="outline" onClick={goHome}>
              {t('Back to HomePage')}
            </Button>
          ) : (
            <MissingSessionActions sessionId={currentSessionId} onBack={goHome} />
          )}
        </div>
      </Page>
    )
  )
}
