import {
  EMPTY_KB_CITATIONS,
  extractKbCitationsByMessage,
  type KbCitationSnapshot,
} from '@chatbox/core/knowledge-base/citations'
import type { SessionHeaderRead } from '@chatbox/core/ports'
import { getSessionActionGate } from '@chatbox/core/session/action-gates'
import { isActionAvailableInMode, resolveSessionMode, type SessionMode } from '@chatbox/core/session/mode-policy'
import type { PromptCacheDeleteTarget } from '@chatbox/core/session/prompt-cache-policy'
import { type BranchSwitchRows, useBranchSwitchRows, useIsBranchSwitching } from '@chatbox/react/query'
import NiceModal from '@ebay/nice-modal-react'
import { Button, Flex, Loader, Stack, Transition } from '@mantine/core'
import { useThrottledCallback } from '@mantine/hooks'
import { TestId } from '@shared/automation/testids'
import type { Message as SessionMessage, SessionThreadBrief } from '@shared/types'
import {
  IconArrowBarToUp,
  IconArrowUp,
  IconListTree,
  IconMessagePlus,
  IconPencil,
  IconReload,
  IconSwitch3,
  IconTrash,
} from '@tabler/icons-react'
import { useAtomValue } from 'jotai'
import {
  type FC,
  Fragment,
  forwardRef,
  memo,
  type ReactNode,
  type UIEvent,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  type ContextProp,
  type FlatScrollIntoViewLocation,
  type ListProps,
  Virtuoso,
  type VirtuosoHandle,
} from 'react-virtuoso'
import { rendererApplication } from '@/app/renderer-application'
import { contentColumnClassName, paddedContentColumnClassName } from '@/components/layout/contentColumn'
import { useMyCopilots } from '@/hooks/useCopilots'
import { platformTypeAtom } from '@/hooks/useNeedRoomForWinControls'
import { useIsSmallScreen } from '@/hooks/useScreenChange'
import { useSessionControls } from '@/hooks/useSessionLockState'
import type { useSessionTranscript } from '@/hooks/useSessionPresentation'
import { cn } from '@/lib/utils'
import platform from '@/platform'
import { useSessionAgentMode } from '@/stores/session/agent-mode'
import { removeMessage } from '@/stores/session/messages'
import { moveThreadToConversations, removeThread, switchThread } from '@/stores/session/threads'
import { useSessionActivity } from '@/stores/sessionActivityStore'
import { settingsStore, useSettingsStore } from '@/stores/settingsStore'
import { uiStore, useUIStore } from '@/stores/uiStore'
import { notifySessionLockBlocked } from '@/utils/session-lock-copy'
import ActionMenu from '../ActionMenu'
import { ErrorBoundary } from '../common/ErrorBoundary'
import { ErrorNotice, ErrorNoticeAction, ErrorNoticeActions, ErrorNoticeDetails } from '../common/ErrorNotice'
import { ScalableIcon } from '../common/ScalableIcon'
import Loading from '../icons/Loading'
import { measureTitleBarOverlayInset, TITLE_BAR_OVERLAY_HEIGHT } from '../layout/title-bar-overlay'
import { BlockCodeCollapsedStateProvider } from '../Markdown'
import ForkGroup from './ForkGroup'
import ForkMarkerMessage from './ForkMarkerMessage'
import Message from './Message'
import MessageMinimapRail from './MessageMinimapRail'
import MessageNavigation, { FLOATING_BUTTON_GLASS_PROPS, ScrollToBottomButton } from './MessageNavigation'
import { getSessionAssistantName } from './message-header'
import { areMinimapAnchorsEqual, buildMessageMinimapAnchors } from './message-navigation-utils'
import { buildTranscriptRenderItems, type MessageRenderItem, type MessageRenderRow } from './message-render-items'
import { SessionPreparationStatus } from './SessionPreparationStatus'
import SummaryMessage from './SummaryMessage'
import { createSendFollowIntent, sendFromHistoryFollowsTail } from './send-follow-intent'
import { getTranscriptFirstItemIndex, getTranscriptItemLocation, withTopInset } from './transcript-virtuoso-position'

type Transcript = ReturnType<typeof useSessionTranscript>
const followOutputToBottom = () => 'auto' as const
function isNonTailExplicitLayout(
  layout: Transcript['layout']
): layout is Exclude<NonNullable<Transcript['layout']>, { kind: 'tail' | 'preserve' }> {
  return layout !== null && layout.kind !== 'tail' && layout.kind !== 'preserve'
}

export interface MessageListRef {
  scrollToTop(): void
  scrollToBottom(): void
  prepareBranchCreation(): Promise<boolean>
  /**
   * Captures, at send time, whether the send should follow the tail. Mobile layouts always follow; wide layouts follow
   * only when the user is at the tail (or has just asked for it) and return null while reading history. The returned
   * check turns false once the user browses away.
   */
  captureSendFollow(): (() => boolean) | null
  scrollToMessage(messageId: string): Promise<boolean>
  setIsNewMessage(value: boolean): void
}

const MessageList = forwardRef<
  MessageListRef,
  {
    headerRead: SessionHeaderRead
    transcript: Transcript
    className?: string
    onScrollbarWidthChange?: (width: number) => void
  }
>(({ headerRead, transcript, className, onScrollbarWidthChange }, ref) => {
  const { t } = useTranslation()
  const session = headerRead.header
  const controller = transcript.controller
  const isSmallScreen = useIsSmallScreen()
  // Small screens float the session header over the top of the list; explicit targets land below it.
  const smallScreen = useRef(isSmallScreen)
  smallScreen.current = isSmallScreen
  const topInset = useCallback(() => (smallScreen.current ? measureTitleBarOverlayInset() : 0), [])
  const activity = useSessionActivity(session.id)
  const platformType = useAtomValue(platformTypeAtom)
  const widthFull = useUIStore((state) => state.widthFull)
  const hideSystemPromptSetting = useSettingsStore((state) => state.hideSystemPromptMessage)
  const globalMaxContextMessageCount = useSettingsStore((state) => state.maxContextMessageCount)
  const sessionMode = resolveSessionMode(useSessionAgentMode(session.id).value)
  const { copilots } = useMyCopilots()
  const assistantName = getSessionAssistantName(session, copilots)
  const controls = useSessionControls(session, session.id)
  const sessionLocks = controls.locks
  const hideSystemPrompt = hideSystemPromptSetting || !isActionAvailableInMode('session-system-prompt', sessionMode)
  const container = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLElement | null>(null)
  const [scrollerElement, setScrollerElement] = useState<HTMLElement | null>(null)
  const virtuoso = useRef<VirtuosoHandle>(null)
  const owner = useMemo(() => Symbol(session.id), [session.id])
  const { threads: sessionThreads, hasNextPage: moreSessionThreads } =
    rendererApplication.sessionHooks.useSessionThreads(session.id, {
      enabled: transcript.firstWindowReady,
    })
  // Empty archived thread rows are not visible threads, so they never make a single thread look like several.
  // Unloaded summary pages may still hold a visible thread, so a partial list is judged by its row count.
  const showThreadLabels = moreSessionThreads
    ? sessionThreads.length > 1
    : sessionThreads.filter((thread) => thread.rootMessageId !== null || thread.threadOrder < 0).length > 1
  const items = useMemo(
    () =>
      buildTranscriptRenderItems(transcript.rows, transcript.threads).filter(
        (item) => showThreadLabels || item.type !== 'thread'
      ),
    [transcript.rows, transcript.threads, showThreadLabels]
  )
  const rowsById = useMemo(() => new Map(transcript.rows.map((row) => [row.messageId, row])), [transcript.rows])
  const branchSwitch = useBranchSwitchRows(
    rendererApplication.forkSwitches,
    session.id,
    transcript.rows,
    transcript.isSwitchingBranch
  )
  // Fork controls sit above the branch head shown after the branch point, the message they switch. While a switch
  // loads the selected branch, the previous head stays shown and keeps the controls. They stay under the pivot when
  // no head is loaded after the branch point (outside the window or an empty branch) or it is not a conversation message.
  const forkByHeadId = useMemo(() => {
    const result = new Map<string, { pivotId: string; fork: NonNullable<(typeof transcript.rows)[number]['fork']> }>()
    const shownChildIds = new Map<string, string>()
    for (const row of transcript.rows)
      if (row.parentMessageId && !shownChildIds.has(row.parentMessageId))
        shownChildIds.set(row.parentMessageId, row.messageId)
    for (const row of transcript.rows) {
      if (!row.fork || row.fork.count <= 1) continue
      const branchPoint = rowsById.get(row.fork.branchPointId)
      const activeId = branchPoint?.activeChildId
      const headId =
        activeId && rowsById.has(activeId)
          ? activeId
          : branchPoint
            ? shownChildIds.get(branchPoint.messageId)
            : undefined
      const head = headId ? rowsById.get(headId)?.message : undefined
      if (!head || !canHostForkControls(head)) continue
      result.set(head.id, { pivotId: row.messageId, fork: row.fork })
    }
    return result
  }, [transcript.rows, rowsById])
  // A new compaction point may only follow every summary of the active conversation: inserting one before an
  // existing summary would cover part of that summary's prefix twice. Archived threads are read-only history.
  const compactHereIds = useMemo(() => {
    const ids = new Set<string>()
    for (const row of transcript.rows) {
      if (row.threadId !== headerRead.activeThreadId) continue
      if (row.message.isSummary) ids.clear()
      else ids.add(row.messageId)
    }
    return ids
  }, [transcript.rows, headerRead.activeThreadId])
  const attachedForkPivotIds = useMemo(
    () => new Set([...forkByHeadId.values()].map(({ pivotId }) => pivotId)),
    [forkByHeadId]
  )
  const threadById = useMemo(
    () => new Map(transcript.threads.map((thread) => [thread.threadId, thread])),
    [transcript.threads]
  )
  const kbCitationsCacheRef = useRef<{
    signature: Array<{ id: string; result: unknown }>
    byKbMessageId: ReadonlyMap<string, ReadonlyMap<string, KbCitationSnapshot>>
  }>({ signature: [], byKbMessageId: new Map() })
  const kbCitationsByMessageId = useMemo(() => {
    const signature: Array<{ id: string; result: unknown }> = []
    for (const row of transcript.rows) {
      const parts = row.message.contentParts
      if (!parts?.length) continue
      for (const part of parts) {
        if (
          part.type === 'tool-call' &&
          part.state === 'result' &&
          (part.toolName === 'knowledge_base' || part.toolName === 'query_knowledge_base')
        ) {
          signature.push({ id: part.toolCallId, result: part.result })
        }
      }
    }
    const prev = kbCitationsCacheRef.current
    const unchanged =
      prev.signature.length === signature.length &&
      prev.signature.every(
        (entry, idx) => entry.id === signature[idx].id && Object.is(entry.result, signature[idx].result)
      )
    const byKbMessageId = unchanged
      ? prev.byKbMessageId
      : extractKbCitationsByMessage(transcript.rows.map((row) => row.message))
    if (!unchanged) {
      kbCitationsCacheRef.current = { signature, byKbMessageId }
    }
    const byMessageId = new Map<string, ReadonlyMap<string, KbCitationSnapshot>>()
    let available: ReadonlyMap<string, KbCitationSnapshot> = EMPTY_KB_CITATIONS
    for (const row of transcript.rows) {
      available = byKbMessageId.get(row.message.id) ?? available
      byMessageId.set(row.message.id, available)
    }
    return byMessageId
  }, [transcript.rows])
  const [highlight, setHighlight] = useState<{ messageId: string } | null>(null)
  const [isNewMessage, setIsNewMessage] = useState(false)
  const [viewportHeight, setViewportHeight] = useState(0)
  const [atBottom, setAtBottom] = useState(false)
  const [atTop, setAtTop] = useState(false)
  const [showScrollToPrev, setShowScrollToPrev] = useState(false)
  const lastScrollTop = useRef<number>()
  const scrollNavigationTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const navigationBar = useRef<HTMLDivElement | null>(null)
  useEffect(
    () => () => {
      if (scrollNavigationTimer.current) clearTimeout(scrollNavigationTimer.current)
    },
    []
  )
  const hideScrollNavigation = useCallback(() => {
    if (scrollNavigationTimer.current) {
      clearTimeout(scrollNavigationTimer.current)
      scrollNavigationTimer.current = null
    }
    lastScrollTop.current = undefined
    setShowScrollToPrev(false)
  }, [])
  // An explicit jump places its target at the top of the list, where the small-screen bar would cover it.
  const positioningExplicitTarget = useCallback(() => {
    const layout = controller.getSnapshot().layout
    return !!layout && layout.kind !== 'preserve'
  }, [controller])
  useLayoutEffect(
    () =>
      controller.subscribe(() => {
        if (positioningExplicitTarget()) hideScrollNavigation()
      }),
    [controller, positioningExplicitTarget, hideScrollNavigation]
  )
  const handleScrollTopThrottled = useThrottledCallback((scrollTop: number) => {
    if (positioningExplicitTarget()) {
      hideScrollNavigation()
      return
    }
    if (typeof lastScrollTop.current === 'number') {
      if (scrollNavigationTimer.current) {
        clearTimeout(scrollNavigationTimer.current)
        scrollNavigationTimer.current = null
      }
      if (scrollTop > 0 && scrollTop < lastScrollTop.current) {
        setShowScrollToPrev(true)
        scrollNavigationTimer.current = setTimeout(() => setShowScrollToPrev(false), 3000)
      } else {
        setShowScrollToPrev(false)
      }
    }
    lastScrollTop.current = scrollTop
  }, 256)
  const [showNavigation, setShowNavigation] = useState(false)
  const progress = useRef(0)
  const observedScrollTop = useMemo(() => ({ current: 0 }), [controller])
  const userDirection = useRef<'older' | 'newer' | null>(null)
  const touchY = useRef<number | null>(null)
  const scrolling = useMemo(
    () => ({ current: false, settleTimer: null as ReturnType<typeof setTimeout> | null }),
    [controller, transcript.windowEpoch]
  )
  useEffect(
    () => () => {
      if (scrolling.settleTimer !== null) clearTimeout(scrolling.settleTimer)
    },
    [scrolling]
  )
  const scrollbarPointer = useRef<{ pointerId: number; scrollTop: number } | null>(null)
  const browseOperation = useRef({ controller, requestId: 0, paging: false })
  const synchronizeBrowseIntent = useCallback(() => {
    const operation = controller.getSnapshot().operation
    const paging =
      !!operation && operation.phase !== 'error' && (operation.kind === 'older' || operation.kind === 'newer')
    if (browseOperation.current.paging && !paging) userDirection.current = null
    browseOperation.current.paging = paging
    const explicit = operation && ['open', 'navigate', 'branch'].includes(operation.kind)
    if (
      browseOperation.current.controller === controller &&
      (!explicit || browseOperation.current.requestId === operation.requestId)
    )
      return
    browseOperation.current = { controller, requestId: explicit ? operation.requestId : 0, paging }
    userDirection.current = null
    touchY.current = null
    scrollbarPointer.current = null
  }, [controller])
  useLayoutEffect(() => {
    synchronizeBrowseIntent()
    return controller.subscribe(synchronizeBrowseIntent)
  }, [controller, synchronizeBrowseIntent])
  const live = useRef({ transcript, items, rowsById })
  live.current = { transcript, items, rowsById }
  const [position, setPosition] = useState(() => ({
    epoch: transcript.windowEpoch,
    items,
    firstItemIndex: 1_000_000,
    initialLocation: getTranscriptItemLocation(items, transcript.layout, topInset()),
    initialRequestId: transcript.layout?.requestId,
  }))
  if (position.items !== items || position.epoch !== transcript.windowEpoch) {
    const newWindow = position.epoch !== transcript.windowEpoch
    setPosition({
      epoch: transcript.windowEpoch,
      items,
      firstItemIndex: newWindow
        ? 1_000_000
        : getTranscriptFirstItemIndex(position.items, items, position.firstItemIndex),
      initialLocation: newWindow
        ? getTranscriptItemLocation(items, transcript.layout, topInset())
        : position.initialLocation,
      initialRequestId: newWindow ? transcript.layout?.requestId : position.initialRequestId,
    })
  }
  const atBottomRef = useMemo(() => ({ current: false }), [controller])
  const measuredEpoch = useRef<number | null>(null)
  const positionedRequest = useRef<number | null>(null)
  const scrollToItem = useCallback(
    (index: number, align: 'start' | 'end' | 'center' = 'start', behavior: 'auto' | 'smooth' = 'auto') => {
      virtuoso.current?.scrollToIndex(withTopInset({ index, align, behavior }, topInset()))
    },
    [topInset]
  )
  const sendFollowIntent = useMemo(createSendFollowIntent, [controller])
  const [followOutput, setFollowOutputState] = useState(false)
  const followOutputRef = useMemo(() => ({ current: false }), [controller])
  const branchFollow = useMemo(
    () => ({ paused: false, operationId: 0, nonTailLayoutRequestId: 0, downwardScroll: false }),
    [controller]
  )
  const branchCreation = useMemo(() => ({ active: true, cancel: null as (() => void) | null }), [controller, owner])
  const cancelBranchCreation = useCallback(() => branchCreation.cancel?.(), [branchCreation])
  useLayoutEffect(() => {
    branchCreation.active = true
    return () => {
      branchCreation.active = false
      branchCreation.cancel?.()
    }
  }, [branchCreation])
  const setFollowOutput = useCallback(
    (value: boolean) => {
      followOutputRef.current = value
      setFollowOutputState(value)
    },
    [followOutputRef]
  )
  const followChangedRowsToBottom = useCallback(
    ({ totalCount }: { totalCount: number }): FlatScrollIntoViewLocation => ({
      index: totalCount - 1,
      align: 'end',
      behavior: 'auto',
      // Virtuoso may wait for a measurement; a newer user scroll must cancel that pending tail request.
      calculateViewLocation: ({ locationParams }) =>
        followOutputRef.current && !branchFollow.paused && !controller.getSnapshot().hasNewer ? locationParams : null,
    }),
    [branchFollow, controller, followOutputRef]
  )
  useLayoutEffect(() => {
    if (transcript.hasNewer) setFollowOutput(false)
  }, [transcript.hasNewer, setFollowOutput])
  const leaveTail = useCallback(() => {
    cancelBranchCreation()
    sendFollowIntent.leaveTail()
    atBottomRef.current = false
    if (controller.getSnapshot().operation?.branchMode === 'create') branchFollow.paused = true
    branchFollow.downwardScroll = false
    setFollowOutput(false)
  }, [atBottomRef, branchFollow, cancelBranchCreation, controller, sendFollowIntent, setFollowOutput])
  const pauseTailFollow = useCallback(() => {
    leaveTail()
    branchFollow.paused = true
    branchFollow.downwardScroll = false
    observedScrollTop.current = scroller.current?.scrollTop ?? 0
  }, [branchFollow, leaveTail, observedScrollTop])
  useLayoutEffect(() => {
    const synchronizeBranchFollow = () => {
      const state = controller.getSnapshot()
      const operation = state.operation
      if (operation?.kind !== 'branch') {
        if (isNonTailExplicitLayout(state.layout) && branchFollow.nonTailLayoutRequestId !== state.layout.requestId) {
          branchFollow.nonTailLayoutRequestId = state.layout.requestId
          branchFollow.paused = true
          branchFollow.downwardScroll = false
          observedScrollTop.current = scroller.current?.scrollTop ?? 0
          sendFollowIntent.leaveTail()
          setFollowOutput(false)
        }
        return
      }
      const operationId = operation.branchOperationId ?? operation.requestId
      if (branchFollow.operationId === operationId) return
      // Branch creation announces itself before replacing rows, so a shorter reply cannot turn history into tail intent.
      const followCreatedBranch =
        operation.branchMode === 'create' && !state.hasNewer && (followOutputRef.current || atBottomRef.current)
      branchFollow.operationId = operationId
      branchFollow.paused = !followCreatedBranch
      branchFollow.downwardScroll = false
      observedScrollTop.current = scroller.current?.scrollTop ?? 0
      sendFollowIntent.leaveTail()
      if (followCreatedBranch) sendFollowIntent.requestTail()
      setFollowOutput(followCreatedBranch)
    }
    synchronizeBranchFollow()
    const unsubscribe = controller.subscribe(synchronizeBranchFollow)
    return () => {
      unsubscribe()
      sendFollowIntent.leaveTail()
    }
  }, [atBottomRef, branchFollow, controller, followOutputRef, observedScrollTop, sendFollowIntent, setFollowOutput])
  const resumeTailAfterUserScroll = useCallback(() => {
    if (!branchFollow.paused || !branchFollow.downwardScroll || !atBottomRef.current) return
    const state = controller.getSnapshot()
    if (state.hasNewer || state.operation || state.layout) return
    branchFollow.paused = false
    branchFollow.downwardScroll = false
    setFollowOutput(true)
  }, [atBottomRef, branchFollow, controller, setFollowOutput])
  useEffect(() => {
    if (!highlight) return
    const timer = setTimeout(() => setHighlight(null), 2500)
    return () => clearTimeout(timer)
  }, [highlight])

  const navigate = useCallback(
    (origin: 'head' | 'tail' | { messageId: string }) => {
      cancelBranchCreation()
      if (origin === 'tail') {
        branchFollow.paused = false
        branchFollow.downwardScroll = false
        sendFollowIntent.requestTail()
        setFollowOutput(true)
      } else pauseTailFollow()
      if (typeof origin === 'object') setHighlight({ messageId: origin.messageId })
      return controller.navigate(origin)
    },
    [branchFollow, cancelBranchCreation, controller, pauseTailFollow, sendFollowIntent, setFollowOutput]
  )
  const prepareBranchCreation = useCallback((): Promise<boolean> => {
    cancelBranchCreation()
    if (!branchCreation.active) return Promise.resolve(false)
    setIsNewMessage(false)
    branchFollow.paused = false
    branchFollow.downwardScroll = false
    sendFollowIntent.requestTail()
    setFollowOutput(true)
    return new Promise((resolve) => {
      const token = {}
      let frame = 0
      let finished = false
      let loaded = false
      let seek: { geometry: string; done: boolean } | null = null
      let requestId: number | undefined
      let bottomGeometry: string | null = null
      const finish = (success: boolean) => {
        if (finished) return
        finished = true
        clearTimeout(timeout)
        cancelAnimationFrame(frame)
        branchCreation.cancel = null
        if (!success) {
          controller.cancelNavigation(token)
          sendFollowIntent.leaveTail()
          followOutputRef.current = false
          if (branchCreation.active) setFollowOutput(false)
        }
        resolve(success)
      }
      const timeout = setTimeout(() => finish(false), 10_000)
      branchCreation.cancel = () => finish(false)
      const check = () => {
        if (finished) return
        const state = controller.getSnapshot()
        if (!branchCreation.active || (state.operation && state.operation.requestId !== requestId)) {
          finish(false)
          return
        }
        const element = scroller.current
        if (
          loaded &&
          !state.operation &&
          !state.layout &&
          !state.hasNewer &&
          live.current.transcript.windowEpoch === state.windowEpoch &&
          measuredEpoch.current === state.windowEpoch &&
          element?.isConnected &&
          element.clientHeight > 0 &&
          virtuoso.current
        ) {
          const geometry = `${state.windowEpoch}:${element.scrollHeight}:${element.clientHeight}`
          const atTail = Math.abs(Math.max(0, element.scrollHeight - element.clientHeight) - element.scrollTop) <= 4
          // A seek can complete before a measurement retry. Observe the old tail on consecutive frames before creating rows.
          if (seek?.done && atTail) {
            if (bottomGeometry === geometry) {
              setFollowOutput(true)
              finish(true)
              return
            }
            bottomGeometry = geometry
          } else {
            bottomGeometry = null
            if ((!seek || seek.done) && seek?.geometry !== geometry) {
              const request = { geometry, done: false }
              seek = request
              virtuoso.current.scrollIntoView({
                index: live.current.items.length - 1,
                align: 'end',
                behavior: 'auto',
                calculateViewLocation: ({ locationParams }) => (finished ? null : locationParams),
                done: () => {
                  request.done = true
                },
              })
            }
          }
        } else bottomGeometry = null
        frame = requestAnimationFrame(check)
      }
      const navigating = controller.navigate('tail', undefined, { owner: token })
      requestId = controller.getSnapshot().operation?.requestId
      void navigating.then(
        (success) => {
          loaded = success
          if (!success) finish(false)
        },
        () => finish(false)
      )
      frame = requestAnimationFrame(check)
    })
  }, [
    branchCreation,
    branchFollow,
    cancelBranchCreation,
    controller,
    followOutputRef,
    sendFollowIntent,
    setFollowOutput,
  ])
  useImperativeHandle(
    ref,
    () => ({
      scrollToTop: () => {
        void navigate('head')
      },
      scrollToBottom: () => {
        void navigate('tail')
      },
      prepareBranchCreation,
      captureSendFollow: () => {
        if (sendFromHistoryFollowsTail({ platformType: platform.type, isSmallScreen }))
          return sendFollowIntent.capture(true)
        const state = controller.getSnapshot()
        const atTail =
          (followOutputRef.current || atBottomRef.current) &&
          !state.hasNewer &&
          state.operation?.kind !== 'branch' &&
          (!state.layout || state.layout.kind === 'tail')
        return sendFollowIntent.capture(atTail)
      },
      scrollToMessage: (messageId) => navigate({ messageId }),
      setIsNewMessage,
    }),
    [atBottomRef, controller, followOutputRef, isSmallScreen, navigate, prepareBranchCreation, sendFollowIntent]
  )
  useEffect(() => {
    uiStore.getState().setMessageListElement(container)
    uiStore.getState().setTranscriptNavigation({
      owner,
      sessionId: session.id,
      prepareBranchCreation,
      navigateMessage: async (messageId) => {
        pauseTailFollow()
        setHighlight({ messageId })
        return controller.navigate({ messageId })
      },
      openSearch: async (messageId) => {
        pauseTailFollow()
        const opened = await controller.openSearch(messageId)
        if (opened) setHighlight({ messageId })
        return opened
      },
      viewThread: async (threadId) => {
        pauseTailFollow()
        return controller.viewThread(threadId)
      },
      scrollToIndex: ({ index, align, behavior }) => {
        cancelBranchCreation()
        if (index === 0 || index === 'LAST') navigate(index === 0 ? 'head' : 'tail')
        else if (virtuoso.current && scroller.current) scrollToItem(index, align, behavior)
        return true
      },
    })
    return () => {
      if (uiStore.getState().transcriptNavigation?.owner === owner) {
        uiStore.getState().setTranscriptNavigation(null)
        uiStore.getState().setMessageListElement(null)
      }
    }
  }, [
    owner,
    session.id,
    controller,
    cancelBranchCreation,
    navigate,
    pauseTailFollow,
    prepareBranchCreation,
    scrollToItem,
  ])

  const userInput = useCallback(() => {
    cancelBranchCreation()
    const state = controller.getSnapshot()
    if (state.layout && state.firstWindowReady) controller.cancelLayout(state.layout.requestId)
  }, [cancelBranchCreation, controller])
  const applyLayout = useCallback(() => {
    const state = live.current.transcript
    const layout = state.layout
    if (!layout || !virtuoso.current) return
    if (
      layout.kind !== 'preserve' &&
      layout.requestId !== position.initialRequestId &&
      positionedRequest.current !== layout.requestId
    ) {
      positionedRequest.current = layout.requestId
      virtuoso.current.scrollToIndex(getTranscriptItemLocation(live.current.items, layout, topInset()))
    }
    if (!live.current.items.length || measuredEpoch.current === state.windowEpoch) {
      const applied = controller.acknowledgeLayout(layout.requestId)
      if (applied && state.operation?.kind === 'open' && layout.kind === 'anchor' && layout.anchor.messageId) {
        setHighlight({ messageId: layout.anchor.messageId })
      }
    }
  }, [controller, position.initialRequestId, topInset])
  useLayoutEffect(() => {
    applyLayout()
  }, [transcript.layout, items, applyLayout])
  useEffect(() => {
    const release = (event: PointerEvent) => {
      if (scrollbarPointer.current?.pointerId === event.pointerId) scrollbarPointer.current = null
    }
    document.addEventListener('pointerup', release)
    document.addEventListener('pointercancel', release)
    return () => {
      scrollbarPointer.current = null
      document.removeEventListener('pointerup', release)
      document.removeEventListener('pointercancel', release)
    }
  }, [])
  const loadAtEdge = useCallback(
    (direction: 'older' | 'newer') => {
      synchronizeBrowseIntent()
      if (userDirection.current !== direction || !progress.current) return
      // iOS touch scrolling can overwrite Virtuoso's prepend compensation on the next native scroll event.
      if (platformType === 'ios' && (scrolling.current || scrolling.settleTimer !== null || touchY.current !== null))
        return
      const element = scroller.current
      if (
        platformType === 'ios' &&
        element &&
        (element.scrollTop < 0 || element.scrollTop > Math.max(0, element.scrollHeight - element.clientHeight))
      )
        return
      const state = controller.getSnapshot()
      if (state.operation || state.layout) return
      if (direction === 'older' && state.hasOlder) void controller.loadOlder(progress.current)
      if (direction === 'newer' && state.hasNewer) void controller.loadNewer(progress.current)
    },
    [controller, platformType, scrolling, synchronizeBrowseIntent]
  )
  const onScroll = useCallback(
    (event?: UIEvent): void => {
      synchronizeBrowseIntent()
      const element = scroller.current
      if (!element) return
      if (event && platformType === 'ios') {
        // A final native bounce event can arrive after Virtuoso reports idle. Wait for that event to settle
        // before paging; Virtuoso normalizes negative offsets, so it may not emit another idle transition.
        if (scrolling.settleTimer !== null) clearTimeout(scrolling.settleTimer)
        scrolling.settleTimer = setTimeout(() => {
          scrolling.settleTimer = null
          onScroll()
        }, 120)
      }
      const scrolledDown = element.scrollTop > observedScrollTop.current
      observedScrollTop.current = element.scrollTop
      const pointer = scrollbarPointer.current
      const delta = pointer ? element.scrollTop - pointer.scrollTop : 0
      if (pointer) pointer.scrollTop = element.scrollTop
      if (delta && controller.getSnapshot().layout) userInput()
      if (controller.getSnapshot().layout) return
      if (delta) {
        progress.current++
        userDirection.current = delta < 0 ? 'older' : 'newer'
        if (delta < 0) leaveTail()
      }
      if (event && scrolledDown && userDirection.current === 'newer' && !controller.getSnapshot().operation) {
        branchFollow.downwardScroll = true
      }
      const maxScrollTop = element.scrollHeight - element.clientHeight
      if (maxScrollTop - element.scrollTop >= 0) handleScrollTopThrottled(element.scrollTop)
      if (element.scrollTop < 512) loadAtEdge('older')
      if (element.scrollHeight - element.clientHeight - element.scrollTop < 512) loadAtEdge('newer')
    },
    [
      branchFollow,
      controller,
      leaveTail,
      loadAtEdge,
      observedScrollTop,
      platformType,
      scrolling,
      userInput,
      synchronizeBrowseIntent,
      handleScrollTopThrottled,
    ]
  )
  const previousRowCount = useRef(transcript.rows.length)
  useLayoutEffect(() => {
    if (!transcript.layout && isNewMessage && transcript.rows.length > previousRowCount.current) {
      const index = items.findIndex((item) => item.rows[0]?.messageId === headerRead.summary.lastUserMessageId)
      if (index >= 0) {
        setFollowOutput(false)
        if (virtuoso.current && scroller.current) scrollToItem(index)
      }
    }
    previousRowCount.current = transcript.rows.length
  }, [
    transcript.rows,
    transcript.layout,
    items,
    isNewMessage,
    headerRead.summary.lastUserMessageId,
    scrollToItem,
    setFollowOutput,
  ])
  const jumpUser = useCallback(
    (direction: 'older' | 'newer') => {
      const state = controller.getSnapshot()
      if (!state.firstWindowReady || (state.operation && state.operation.phase !== 'error') || state.layout) return
      const viewport = scroller.current?.getBoundingClientRect()
      if (!viewport) return
      // Virtuoso also renders overscan rows. Navigation starts from a message currently inside the viewport.
      const visibleMessageId = Array.from(
        container.current?.querySelectorAll<HTMLElement>('[data-transcript-message]') ?? []
      ).find((element) => {
        const bounds = element.getBoundingClientRect()
        return bounds.bottom > viewport.top && bounds.top < viewport.bottom
      })?.dataset.transcriptMessage
      const current = state.rows.findIndex((row) => row.messageId === visibleMessageId)
      if (current < 0) return
      const candidates = direction === 'older' ? state.rows.slice(0, current).reverse() : state.rows.slice(current + 1)
      const target = candidates.find((row) => row.message.role === 'user' && !row.message.isSummary)
      if (!target) return
      const index = live.current.items.findIndex((item) => item.rows.some((row) => row.messageId === target.messageId))
      if (index < 0) return
      leaveTail()
      userDirection.current = null
      touchY.current = null
      scrollbarPointer.current = null
      setHighlight({ messageId: target.messageId })
      // The small-screen navigation bar sits below the header overlay; land the message below both.
      virtuoso.current?.scrollToIndex(
        withTopInset(
          { index, align: 'start' as const, behavior: 'smooth' as const },
          topInset() + (navigationBar.current?.offsetHeight ?? 0)
        )
      )
    },
    [controller, leaveTail, topInset]
  )
  const shouldConfirmPromptCacheDelete = useCallback(
    (messageId: string, target: PromptCacheDeleteTarget) =>
      rendererApplication.sessions.shouldConfirmPromptCacheDelete(session.id, messageId, target, {
        mode: sessionMode,
        maxContextMessageCount: session.settings?.maxContextMessageCount ?? globalMaxContextMessageCount,
      }),
    [session.id, session.settings?.maxContextMessageCount, sessionMode, globalMaxContextMessageCount]
  )
  const renderMessage = (row: MessageRenderRow, first: boolean, last: boolean) => {
    const { message } = row
    const thread = threadById.get(row.threadId)
    const showThread = showThreadLabels && row.messageId === thread?.rootMessageId
    const hidden = message.role === 'system' && (hideSystemPrompt || (message.contentParts.length === 0 && !!row.fork))
    const spacing = first ? 'pt-4' : last ? '!pb-4' : ''
    const forkProps = {
      sessionId: session.id,
      sessionType: session.type || 'chat',
      liveMessages: controls.data?.cancellableMessages ?? [],
      sessionLocks,
      sessionMode,
      assistantAvatarKey: session.assistantAvatarKey,
      sessionPicUrl: session.picUrl,
      assistantName,
    } as const
    const headFork = forkByHeadId.get(message.id)
    const renderMessageItem = (forkSwitcher?: ReactNode) => (
      <Message
        id={message.id}
        msg={message}
        highlighted={message.id === highlight?.messageId}
        sessionId={session.id}
        sessionType={session.type || 'chat'}
        readOnly={session.type === 'picture'}
        className={spacing}
        collapseThreshold={message.role === 'system' ? 150 : undefined}
        buttonGroup={last && message.role === 'assistant' ? 'always' : 'auto'}
        sessionLocks={sessionLocks}
        sessionMode={sessionMode}
        shouldConfirmPromptCacheDelete={shouldConfirmPromptCacheDelete}
        allowGeneratingStop
        assistantAvatarKey={session.assistantAvatarKey}
        sessionPicUrl={session.picUrl}
        assistantName={assistantName}
        forkSwitcher={forkSwitcher}
        compactHereAvailable={compactHereIds.has(message.id)}
        atForkPoint={Boolean(headFork) || (row.fork?.count ?? 0) > 1}
        kbCitations={kbCitationsByMessageId.get(message.id) ?? EMPTY_KB_CITATIONS}
      />
    )
    // Small screens let each message own the 20px gap above it; wide layouts add space around user turns here.
    return (
      <TranscriptRow
        key={message.id}
        branchSwitch={branchSwitch}
        messageId={message.id}
        hostsForkControls={Boolean(headFork) && !hidden && !message.isForkMarker && !message.isSummary}
        pt={message.role === 'user' && !isSmallScreen ? 4 : 0}
      >
        {showThread && (
          <ThreadLabel
            sessionId={session.id}
            sessionMode={sessionMode}
            thread={{
              id: row.threadId,
              name: thread?.name ?? session.name,
              createdAtLabel:
                thread && thread.threadOrder >= 0 ? new Date(thread.createdAt).toLocaleString() : undefined,
            }}
          />
        )}
        {hidden ? (
          <div className={cn('h-px', spacing)} aria-hidden="true" />
        ) : (
          <ErrorBoundary name="message-item">
            {message.isForkMarker ? (
              <ForkMarkerMessage sourceSessionId={message.forkedFromSessionId} className={spacing} />
            ) : message.isSummary ? (
              <SummaryMessage
                msg={message}
                sessionId={session.id}
                sessionMode={sessionMode}
                className={spacing}
                isLatestSummary={message.id === headerRead.summary.lastSummaryMessageId}
                highlighted={message.id === highlight?.messageId}
                shouldConfirmPromptCacheDelete={shouldConfirmPromptCacheDelete}
                onDelete={
                  session.type === 'picture'
                    ? undefined
                    : () => {
                        const gate = getSessionActionGate('delete-summary', sessionLocks)
                        if (!gate.allowed) {
                          void notifySessionLockBlocked(gate.reason, t)
                          return
                        }
                        void removeMessage(session.id, message.id)
                      }
                }
              />
            ) : headFork ? (
              <ForkGroup
                {...forkProps}
                msgId={headFork.pivotId}
                fork={headFork.fork}
                headRole={message.role === 'user' ? 'user' : 'assistant'}
              >
                {renderMessageItem}
              </ForkGroup>
            ) : (
              renderMessageItem()
            )}
          </ErrorBoundary>
        )}
        {row.fork && row.fork.count > 1 && !attachedForkPivotIds.has(message.id) && (
          <ForkGroup {...forkProps} msgId={message.id} fork={row.fork} />
        )}
      </TranscriptRow>
    )
  }
  // A failure is reported where it happened: at the list edge that failed to page, as the empty state when
  // nothing could be opened, or above the list for navigation. Retrying is the only way out of the error, so
  // the notice stays until it succeeds.
  const transcriptErrorAt = !transcript.error
    ? null
    : transcript.rows.length === 0
      ? 'open'
      : transcript.operation?.kind === 'older' || transcript.operation?.kind === 'newer'
        ? transcript.operation.kind
        : 'navigate'
  const transcriptErrorNotice = transcript.error && transcriptErrorAt && (
    <ErrorNotice
      icon="error"
      title={
        {
          open: t('This conversation could not be loaded'),
          older: t('Earlier messages could not be loaded'),
          newer: t('Later messages could not be loaded'),
          navigate: t('Some messages could not be loaded'),
        }[transcriptErrorAt]
      }
    >
      <ErrorNoticeDetails text={transcript.error.message} />
      <ErrorNoticeActions>
        <ErrorNoticeAction icon={IconReload} onClick={() => void transcript.retry()}>
          {t('Try Again')}
        </ErrorNoticeAction>
      </ErrorNoticeActions>
    </ErrorNotice>
  )
  const layoutOnScrollerAttach = useCallback(
    (element: HTMLElement | Window | null) => {
      scroller.current = element instanceof HTMLElement ? element : null
      setScrollerElement(scroller.current)
      setViewportHeight(scroller.current?.clientHeight ?? 0)
      if (scroller.current) applyLayout()
    },
    [applyLayout]
  )
  useLayoutEffect(() => {
    if (!scrollerElement || isSmallScreen) return

    let scrollbarWidth: number | undefined
    const updateScrollbarWidth = (width: number) => {
      const nextWidth = Math.max(0, width)
      if (nextWidth === scrollbarWidth) return
      scrollbarWidth = nextWidth
      scrollerElement.style.setProperty('--chatbox-transcript-scrollbar-width', `${nextWidth}px`)
      onScrollbarWidthChange?.(nextWidth)
    }

    updateScrollbarWidth(scrollerElement.offsetWidth - scrollerElement.clientWidth)
    const observer = new ResizeObserver(([entry]) => {
      const borderBox = entry?.borderBoxSize[0]
      const contentBox = entry?.contentBoxSize[0]
      updateScrollbarWidth(
        borderBox && contentBox
          ? borderBox.inlineSize - contentBox.inlineSize
          : scrollerElement.offsetWidth - scrollerElement.clientWidth
      )
    })
    observer.observe(scrollerElement)
    return () => {
      observer.disconnect()
      scrollerElement.style.removeProperty('--chatbox-transcript-scrollbar-width')
    }
  }, [isSmallScreen, onScrollbarWidthChange, scrollerElement])

  const listContext = useMemo<TranscriptListContext>(
    () => ({
      topInset: isSmallScreen,
      columnClassName: paddedContentColumnClassName(widthFull),
      hasOlder: transcript.hasOlder,
      hasNewer: transcript.hasNewer,
      olderNotice: transcriptErrorAt === 'older' ? transcriptErrorNotice : null,
      newerNotice: transcriptErrorAt === 'newer' ? transcriptErrorNotice : null,
    }),
    [isSmallScreen, widthFull, transcript.hasOlder, transcript.hasNewer, transcriptErrorAt, transcriptErrorNotice]
  )
  const preparation = transcript.preparation
  // Before the first window the status replaces the hidden list; afterwards (a retry) it stays above the list.
  const preparationNotice =
    preparation?.phase === 'failed' ? (
      <ErrorNotice icon="error" title={t("This conversation's files could not be prepared")}>
        <ErrorNoticeDetails text={preparation.error.message} />
        <ErrorNoticeActions>
          <ErrorNoticeAction icon={IconReload} onClick={() => void transcript.retryPreparation()}>
            {t('Try Again')}
          </ErrorNoticeAction>
        </ErrorNoticeActions>
      </ErrorNotice>
    ) : preparation?.phase === 'running' && transcript.firstWindowReady ? (
      <SessionPreparationStatus className="py-1" />
    ) : null
  const followingTail =
    followOutput &&
    followOutputRef.current &&
    !branchFollow.paused &&
    !isNonTailExplicitLayout(transcript.layout) &&
    (transcript.operation?.kind !== 'branch' || transcript.operation.branchMode === 'create') &&
    !transcript.hasNewer
  // Followed content briefly leaves the physical bottom on every growth until Virtuoso scrolls it back.
  const showReturnToTail = transcript.hasNewer || (!atBottom && !followingTail)
  return (
    <div className={cn('w-full h-full min-h-0 mx-auto flex flex-col', className)}>
      <BlockCodeCollapsedStateProvider defaultCollapsed={!!settingsStore.getState().autoCollapseCodeBlock}>
        {preparationNotice && (
          <div className={cn('shrink-0 py-2', !isSmallScreen && 'px-[var(--chatbox-transcript-inline-inset,28px)]')}>
            <div className={paddedContentColumnClassName(widthFull)}>{preparationNotice}</div>
          </div>
        )}
        {transcriptErrorAt === 'navigate' && (
          <div className={cn('shrink-0 py-2', !isSmallScreen && 'px-[var(--chatbox-transcript-inline-inset,28px)]')}>
            <div className={paddedContentColumnClassName(widthFull)}>{transcriptErrorNotice}</div>
          </div>
        )}
        <div
          ref={container}
          data-session-id={session.id}
          data-session-view="rows"
          data-testid={TestId.chat.transcript}
          data-transcript-message-count={transcript.rows.length}
          data-transcript-page-count={transcript.pages.length}
          data-transcript-first-message-id={transcript.rows[0]?.messageId}
          data-transcript-last-message-id={transcript.rows.at(-1)?.messageId}
          data-transcript-window-epoch={transcript.windowEpoch}
          className={cn(
            'overflow-hidden relative min-h-0 flex-1',
            !isSmallScreen && 'px-[var(--chatbox-transcript-inline-inset,28px)]'
          )}
          aria-busy={!!transcript.operation && transcript.operation.phase !== 'error'}
          onPointerDownCapture={(event) => {
            synchronizeBrowseIntent()
            const element = scroller.current
            if (event.pointerType === 'mouse' && event.button === 0 && element && event.target === element) {
              observedScrollTop.current = element.scrollTop
              scrollbarPointer.current = { pointerId: event.pointerId, scrollTop: element.scrollTop }
              userInput()
            }
          }}
          onWheelCapture={(event) => {
            if (event.deltaY === 0) return
            synchronizeBrowseIntent()
            userInput()
            progress.current++
            userDirection.current = event.deltaY < 0 ? 'older' : 'newer'
            if (event.deltaY < 0) leaveTail()
            onScroll()
          }}
          onTouchStartCapture={(event) => {
            synchronizeBrowseIntent()
            touchY.current = event.touches[0]?.clientY ?? null
            userInput()
          }}
          onTouchMoveCapture={(event) => {
            synchronizeBrowseIntent()
            const currentY = event.touches[0]?.clientY
            if (currentY === undefined || touchY.current === null || currentY === touchY.current) return
            const direction = currentY > touchY.current ? 'older' : 'newer'
            userInput()
            progress.current++
            userDirection.current = direction
            if (userDirection.current === 'older') leaveTail()
            touchY.current = currentY
            onScroll()
          }}
          onTouchEndCapture={(event) => {
            touchY.current = event.touches[0]?.clientY ?? null
            if (platformType === 'ios' && !scrolling.current) onScroll()
          }}
          onTouchCancelCapture={(event) => {
            touchY.current = event.touches[0]?.clientY ?? null
            if (platformType === 'ios' && !scrolling.current) onScroll()
          }}
          onKeyDownCapture={(event) => {
            synchronizeBrowseIntent()
            if (['ArrowUp', 'PageUp', 'Home', 'ArrowDown', 'PageDown', 'End'].includes(event.key)) {
              observedScrollTop.current = scroller.current?.scrollTop ?? 0
              userInput()
              progress.current++
              userDirection.current = event.key === 'Home' || event.key.endsWith('Up') ? 'older' : 'newer'
              if (userDirection.current === 'older') leaveTail()
            }
          }}
        >
          {isSmallScreen && (
            <Transition mounted={showScrollToPrev && !atTop} transition="fade">
              {(transitionStyle) => (
                <div
                  ref={navigationBar}
                  style={{ ...transitionStyle, top: TITLE_BAR_OVERLAY_HEIGHT }}
                  className="pointer-events-none absolute z-10 left-0 right-0 flex justify-center px-3 pt-2"
                >
                  <Flex
                    align="center"
                    className="pointer-events-auto max-w-full rounded-full border border-solid border-chatbox-border-primary bg-[color-mix(in_srgb,var(--chatbox-background-primary)_82%,transparent)] px-1 leading-tight shadow-sm backdrop-blur-md"
                  >
                    {[
                      { text: t('Return to the top'), icon: IconArrowBarToUp, onClick: () => navigate('head') },
                      {
                        text: t('Back to previous message'),
                        icon: IconArrowUp,
                        onClick: () => void jumpUser('older'),
                      },
                    ].map((item, index) => (
                      <Fragment key={item.text}>
                        {index > 0 && (
                          <span aria-hidden="true" className="h-4 w-px shrink-0 bg-chatbox-border-primary" />
                        )}
                        <Button
                          variant="transparent"
                          className="min-w-0"
                          classNames={{ section: '!mr-xxs' }}
                          size="xs"
                          h={44}
                          px={12}
                          c="chatbox-tertiary"
                          onClick={item.onClick}
                          leftSection={<ScalableIcon icon={item.icon} size={16} />}
                        >
                          {item.text}
                        </Button>
                      </Fragment>
                    ))}
                  </Flex>
                </div>
              )}
            </Transition>
          )}
          {(transcript.firstWindowReady || items.length > 0 || transcript.operation?.phase !== 'reading') && (
            <div className={cn('h-full', isSmallScreen ? 'chatbox-scroll-under-fade' : 'chatbox-scroll-top-fade')}>
              <Virtuoso
                key={`${session.id}:${transcript.windowEpoch}`}
                style={{
                  scrollbarGutter: isSmallScreen ? 'auto' : 'stable',
                  visibility: transcript.firstWindowReady ? undefined : 'hidden',
                  opacity: transcript.firstWindowReady ? undefined : 0,
                }}
                className={cn('chatbox-scroll-bottom-fade', platformType === 'win32' && 'scrollbar-custom')}
                ref={virtuoso}
                data={items}
                firstItemIndex={position.firstItemIndex}
                computeItemKey={transcriptItemKey}
                followOutput={followingTail ? followOutputToBottom : false}
                // Editing can replace rows without changing their count. Let Virtuoso restore the tail after measuring them.
                scrollIntoViewOnChange={followingTail ? followChangedRowsToBottom : undefined}
                skipAnimationFrameInResizeObserver
                initialTopMostItemIndex={position.initialLocation}
                components={transcriptListComponents}
                context={listContext}
                scrollerRef={layoutOnScrollerAttach}
                onScroll={onScroll}
                isScrolling={(value) => {
                  scrolling.current = value
                  if (!value && platformType === 'ios') onScroll()
                }}
                startReached={() => loadAtEdge('older')}
                endReached={() => loadAtEdge('newer')}
                itemsRendered={(renderedItems) => {
                  if (renderedItems.some((item) => item.size > 0)) {
                    measuredEpoch.current = transcript.windowEpoch
                    applyLayout()
                  }
                }}
                atBottomStateChange={(value) => {
                  setAtBottom(value)
                  atBottomRef.current = value
                  const state = controller.getSnapshot()
                  if (value) {
                    if (branchFollow.paused) resumeTailAfterUserScroll()
                    else
                      setFollowOutput(
                        !state.hasNewer &&
                          !isNonTailExplicitLayout(state.layout) &&
                          state.operation?.kind !== 'newer' &&
                          (state.operation?.kind !== 'branch' || state.operation.branchMode === 'create')
                      )
                  }
                  uiStore.getState().setMessageScrollingAtBottom(value && !state.hasNewer)
                }}
                atTopStateChange={(value) => {
                  setAtTop(value)
                  uiStore.getState().setMessageScrollingAtTop(value && !controller.getSnapshot().hasOlder)
                }}
                increaseViewportBy={{ top: viewportHeight, bottom: viewportHeight }}
                minOverscanItemCount={{ top: 3, bottom: 3 }}
                itemContent={(index, item) => (
                  <div className={contentColumnClassName(widthFull)}>
                    {item.type === 'thread' && (
                      <ThreadLabel
                        sessionId={session.id}
                        sessionMode={sessionMode}
                        thread={{
                          id: item.thread.threadId,
                          name: item.thread.name ?? session.name,
                          createdAtLabel:
                            item.thread.threadOrder >= 0 ? new Date(item.thread.createdAt).toLocaleString() : undefined,
                        }}
                      />
                    )}
                    <Stack
                      gap={0}
                      className={item.type === 'group' && !isSmallScreen ? 'pt-5' : undefined}
                      style={
                        item.type === 'group' && isNewMessage && index === position.firstItemIndex + items.length - 1
                          ? { minHeight: viewportHeight * 0.85 }
                          : undefined
                      }
                    >
                      {item.rows.map((row, messageIndex) =>
                        renderMessage(
                          row,
                          index === position.firstItemIndex && messageIndex === 0,
                          index === position.firstItemIndex + items.length - 1 && messageIndex === item.rows.length - 1
                        )
                      )}
                    </Stack>
                  </div>
                )}
              />
            </div>
          )}
          {preparation?.phase === 'running' && !transcript.firstWindowReady && (
            <div className="absolute inset-0 flex px-md pb-16">
              <SessionPreparationStatus className="m-auto" />
            </div>
          )}
          {transcriptErrorAt === 'open' && (
            <div className="absolute inset-0 flex overflow-y-auto px-md pb-16">
              <div className="m-auto w-full max-w-[560px]">{transcriptErrorNotice}</div>
            </div>
          )}
          {!isSmallScreen && transcript.firstWindowReady && (
            <TranscriptMinimap key={session.id} transcript={transcript} onNavigate={navigate} />
          )}
          {activity === 'generating' && showReturnToTail && (
            <div
              className={cn(
                'absolute left-1/2 -translate-x-1/2',
                atBottom && transcript.hasNewer ? 'bottom-14' : 'bottom-4'
              )}
            >
              <Button
                w={40}
                h={40}
                p={0}
                radius="xl"
                c="chatbox-secondary"
                className={cn(
                  'border border-solid border-chatbox-border-primary shadow-lg',
                  FLOATING_BUTTON_GLASS_PROPS.className
                )}
                style={FLOATING_BUTTON_GLASS_PROPS.style}
                aria-label={t('Generating...')}
                onClick={() => navigate('tail')}
              >
                <Loading height={16} viewBox="0 0 38 24" aria-hidden="true" />
              </Button>
            </div>
          )}
          {!isSmallScreen ? (
            <MessageNavigation
              visible={showNavigation}
              onVisibleChange={setShowNavigation}
              onScrollToTop={() => navigate('head')}
              onScrollToBottom={() => navigate('tail')}
              onScrollToPrev={() => void jumpUser('older')}
              onScrollToNext={() => void jumpUser('newer')}
            />
          ) : (
            <Transition mounted={activity !== 'generating' && showReturnToTail} transition="slide-up">
              {(transitionStyle) => <ScrollToBottomButton onClick={() => navigate('tail')} style={transitionStyle} />}
            </Transition>
          )}
        </div>
      </BlockCodeCollapsedStateProvider>
    </div>
  )
})
export default memo(MessageList)

interface TranscriptListContext {
  /** Small screens: the transparent header overlays the list, so the list starts with a spacer of its height. */
  topInset: boolean
  columnClassName: string
  hasOlder: boolean
  hasNewer: boolean
  olderNotice: ReactNode
  newerNotice: ReactNode
}
function TranscriptEdgeLoading({ hasMore }: { hasMore: boolean }) {
  const { t } = useTranslation()
  const [keepSpace, setKeepSpace] = useState(hasMore)
  if (hasMore && !keepSpace) setKeepSpace(true)
  // Keep the edge's height after its final page so removing the indicator cannot shift the reading position.
  // A newly navigated window mounts its own edge components.
  if (!keepSpace && !hasMore) return null
  return (
    <div className="h-10">
      {hasMore && (
        <div role="status" className="flex h-full items-center justify-center gap-2 text-sm text-chatbox-tint-tertiary">
          <Loader size="xs" aria-hidden="true" />
          <span>{t('Loading...')}</span>
        </div>
      )}
    </div>
  )
}
const transcriptItemKey = (_index: number, item: MessageRenderItem) => item.key

const TRANSCRIPT_GUTTER_CLASS_NAME = 'ps-[var(--chatbox-transcript-scrollbar-width,0px)]'

const transcriptListComponents = {
  List: forwardRef<HTMLDivElement, ListProps & ContextProp<TranscriptListContext> & { className?: string }>(
    function TranscriptItems({ context: _context, ...props }, ref) {
      return <div {...props} ref={ref} className={cn(props.className, TRANSCRIPT_GUTTER_CLASS_NAME)} />
    }
  ),
  Header: ({ context }: ContextProp<TranscriptListContext>) => (
    <div className={TRANSCRIPT_GUTTER_CLASS_NAME}>
      {context.topInset && <div aria-hidden="true" style={{ height: TITLE_BAR_OVERLAY_HEIGHT }} />}
      {context.olderNotice ? (
        <div className={cn(context.columnClassName, 'pt-4')}>{context.olderNotice}</div>
      ) : (
        <TranscriptEdgeLoading hasMore={context.hasOlder} />
      )}
    </div>
  ),
  Footer: ({ context }: ContextProp<TranscriptListContext>) =>
    context.newerNotice ? (
      <div className={TRANSCRIPT_GUTTER_CLASS_NAME}>
        <div className={cn(context.columnClassName, 'pb-4')}>{context.newerNotice}</div>
      </div>
    ) : (
      // Keep the last message clear of the 12px bottom fade, including windows that need no pagination indicator.
      <div className={TRANSCRIPT_GUTTER_CLASS_NAME}>
        <div className="min-h-3">
          <TranscriptEdgeLoading hasMore={context.hasNewer} />
        </div>
      </div>
    ),
}

const TranscriptMinimap = memo(
  ({
    transcript,
    onNavigate,
  }: {
    transcript: Transcript
    onNavigate(origin: 'head' | 'tail' | { messageId: string }): void
  }) => {
    const previous = useRef<ReturnType<typeof buildMessageMinimapAnchors>>([])
    const anchors = useMemo(() => {
      const next = buildMessageMinimapAnchors(transcript.rows)
      if (areMinimapAnchorsEqual(previous.current, next)) return previous.current
      previous.current = next
      return next
    }, [transcript.rows])
    return (
      <MessageMinimapRail
        anchors={anchors}
        onJump={(anchor) => onNavigate({ messageId: anchor.messageId })}
        hasOlder={transcript.hasOlder}
        hasNewer={transcript.hasNewer}
        onLoadOlder={() => void transcript.controller.loadOlder()}
        onLoadNewer={() => void transcript.controller.loadNewer()}
        onEdge={onNavigate}
        loading={!!transcript.operation && transcript.operation.phase !== 'error'}
        error={transcript.error}
        onRetry={() => void transcript.retry()}
      />
    )
  }
)
type ThreadLabelProps = {
  sessionId: string
  sessionMode: SessionMode
  thread: Pick<SessionThreadBrief, 'id' | 'name' | 'createdAtLabel'>
}
const ThreadLabel: FC<ThreadLabelProps> = memo(({ thread, sessionId, sessionMode }) => {
  const { t } = useTranslation()
  const openSessionPanel = useUIStore((s) => s.openSessionPanel)

  const handleOpenHistoryDrawer = useCallback(() => {
    openSessionPanel(sessionId, 'threads')
  }, [openSessionPanel, sessionId])

  const handleEditThreadName = useCallback(async () => {
    if (!thread.id) return
    await NiceModal.show('thread-name-edit', { sessionId, threadId: thread.id })
  }, [sessionId, thread.id])

  const handleContinueThread = useCallback(() => {
    if (!thread.id) return
    void switchThread(sessionId, thread.id)
  }, [sessionId, thread.id])

  const handleMoveToConversations = useCallback(() => {
    if (!thread.id) return
    void moveThreadToConversations(sessionId, thread.id)
  }, [sessionId, thread.id])

  const handleDeleteThread = useCallback(() => {
    if (!thread.id) return
    return removeThread(sessionId, thread.id)
  }, [sessionId, thread.id])

  return (
    <div className="text-center pb-4 pt-8">
      <ActionMenu
        position="bottom"
        items={[
          {
            text: t('Edit Thread Name'),
            icon: IconPencil,
            onClick: handleEditThreadName,
          },
          {
            text: t('Show in Thread List'),
            icon: IconListTree,
            onClick: handleOpenHistoryDrawer,
          },
          ...(sessionMode === 'chat'
            ? [
                {
                  text: t('Continue this thread'),
                  icon: IconSwitch3,
                  onClick: handleContinueThread,
                },
                {
                  text: t('Move to Conversations'),
                  icon: IconMessagePlus,
                  onClick: handleMoveToConversations,
                },
                { divider: true as const },
                {
                  doubleCheck: true,
                  text: t('delete'),
                  icon: IconTrash,
                  onClick: handleDeleteThread,
                },
              ]
            : []),
        ]}
      >
        <span
          data-testid={TestId.message.threadLabel}
          className="cursor-pointer font-bold border-solid border rounded-xxl py-2 px-3 border-slate-400/25"
          onDoubleClick={handleOpenHistoryDrawer}
          // onClick={onClick}
        >
          <span className="pr-1 opacity-60">#</span>
          <span className="truncate inline-block align-bottom max-w-[calc(50%-4rem)] md:max-w-[calc(30%-4rem)]">
            {thread.name || t('New Thread')}
          </span>
          {thread.createdAtLabel && <span className="pl-1 opacity-60 text-xs">{thread.createdAtLabel}</span>}
        </span>
      </ActionMenu>
    </div>
  )
})

function canHostForkControls(message: SessionMessage): boolean {
  return (
    (message.role === 'user' || message.role === 'assistant') &&
    !message.isSummary &&
    !message.isForkMarker &&
    !message.backgroundTask
  )
}

function TranscriptRow({
  branchSwitch,
  messageId,
  hostsForkControls,
  pt,
  children,
}: {
  branchSwitch: BranchSwitchRows
  messageId: string
  hostsForkControls: boolean
  pt: number
  children: ReactNode
}) {
  const switching = useIsBranchSwitching(branchSwitch, messageId)
  return (
    <Stack
      gap={0}
      pt={pt}
      data-transcript-message={messageId}
      data-branch-switching={switching ? (hostsForkControls ? 'head' : 'row') : undefined}
      aria-busy={switching || undefined}
    >
      {children}
    </Stack>
  )
}
