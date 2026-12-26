import {
  type BuiltInBrowserFloatingPlacement,
  DEFAULT_BUILT_IN_BROWSER_FLOATING_PLACEMENT,
} from '@shared/built-in-browser'
import type { LocalWorkCapabilityId } from '@shared/mobile-work/capabilities'
import type {
  AgentModeEntry,
  AgentModeValue,
  CommandApprovalMode,
  KnowledgeBase,
  MessagePicture,
  Toast,
} from '@shared/types'
import type { RefObject } from 'react'
import { v4 as uuidv4 } from 'uuid'
import { createStore, useStore } from 'zustand'
import { combine, persist } from 'zustand/middleware'
import platform from '@/platform'
import { safeStorage } from './safeStorage'

export type SearchDialogScope = 'all' | 'global' | 'current-session'

export interface TranscriptNavigation {
  readonly owner: symbol
  readonly sessionId: string
  prepareBranchCreation(): Promise<boolean>
  navigateMessage(messageId: string): Promise<boolean>
  openSearch(messageId: string): Promise<boolean>
  viewThread(threadId: string): Promise<boolean>
  scrollToIndex(location: {
    index: number | 'LAST'
    align: 'start' | 'center' | 'end'
    behavior: 'auto' | 'smooth'
  }): boolean
}

/** Tabs of the conversation side panel: pinned tools first, then the built-in browser's pages. */
export type SessionPanelTab = 'settings' | 'threads' | 'web'

export type FullscreenChatDockMode = 'input' | 'panel' | 'expanded'

export interface SessionPanelState {
  open: boolean
  tab: SessionPanelTab
  /** Browser tab shown while `tab` is `web`. */
  webTab?: string
  /** Browser tabs the model read while another tab was showing. */
  unseenWebTabs: string[]
  browserFullscreen?: boolean
  fullscreenChatDock?: FullscreenChatDockMode
}

export const DEFAULT_SESSION_PANEL: SessionPanelState = {
  open: false,
  tab: 'settings',
  unseenWebTabs: [],
}

const isSmallScreenViewport = () => {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(max-width: 599.95px)').matches
  )
}

function updateSessionWebBrowsingMap(
  current: Record<string, boolean | undefined>,
  sessionId: string,
  enabled: boolean
) {
  const next = { ...current, [sessionId]: enabled }
  if (sessionId !== 'new') {
    delete next.new
  }
  return next
}

type FullscreenSidebarState = {
  showSidebar: boolean
  sidebarBeforeBrowserFullscreen: { sessionId: string; showSidebar: boolean } | null
}

function collapseSidebarState(state: FullscreenSidebarState, sessionId: string) {
  const previous = state.sidebarBeforeBrowserFullscreen
  if (!state.showSidebar && previous?.sessionId === sessionId) return {}
  return {
    showSidebar: false,
    sidebarBeforeBrowserFullscreen: { sessionId, showSidebar: previous?.showSidebar ?? state.showSidebar },
  }
}

function restoreSidebarState(state: FullscreenSidebarState, sessionId: string) {
  const previous = state.sidebarBeforeBrowserFullscreen
  if (previous?.sessionId !== sessionId) return {}
  return { showSidebar: previous.showSidebar, sidebarBeforeBrowserFullscreen: null }
}

function transitionBrowserFullscreen(
  state: FullscreenSidebarState & {
    sessionPanels: Record<string, SessionPanelState | undefined>
  },
  sessionId: string,
  fullscreen: boolean
) {
  const current = state.sessionPanels[sessionId]
  if (!current?.open) return {}
  if (fullscreen) {
    if (current.tab !== 'web' || current.browserFullscreen) return {}
    return {
      ...collapseSidebarState(state, sessionId),
      sessionPanels: {
        ...state.sessionPanels,
        [sessionId]: {
          ...current,
          browserFullscreen: true,
          fullscreenChatDock: 'input' as const,
        },
      },
    }
  }
  if (!current.browserFullscreen) return {}
  return {
    ...restoreSidebarState(state, sessionId),
    sessionPanels: {
      ...state.sessionPanels,
      [sessionId]: { ...current, browserFullscreen: false, fullscreenChatDock: 'input' as const },
    },
  }
}

// UI store for managing UI-related state
// 不能使用immer middleware，会导致RefObject出问题
export type SessionKnowledgeBaseRef = Pick<KnowledgeBase, 'id' | 'name'>

function parsePositiveIntId(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw > 0 ? raw : null
  }
  if (typeof raw === 'string' && /^[1-9]\d*$/.test(raw)) {
    const parsed = Number.parseInt(raw, 10)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
  }
  return null
}

export function normalizeSessionKnowledgeBases(value: unknown): SessionKnowledgeBaseRef[] {
  if (!value) {
    return []
  }
  const items = Array.isArray(value) ? value : [value]
  const seen = new Set<number>()
  const normalized: SessionKnowledgeBaseRef[] = []
  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue
    }
    const record = item as { id?: unknown; name?: unknown }
    const id = parsePositiveIntId(record.id)
    const name = typeof record.name === 'string' ? record.name : ''
    if (id === null || seen.has(id)) {
      continue
    }
    seen.add(id)
    normalized.push({ id, name })
  }
  return normalized
}

export function normalizeSessionKnowledgeBaseMap(
  rawMap: unknown
): Record<string, SessionKnowledgeBaseRef[] | undefined> {
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) {
    return {}
  }
  const result: Record<string, SessionKnowledgeBaseRef[] | undefined> = {}
  for (const [sessionId, value] of Object.entries(rawMap as Record<string, unknown>)) {
    const normalized = normalizeSessionKnowledgeBases(value)
    if (normalized.length > 0) {
      result[sessionId] = normalized
    }
  }
  return result
}

function serializeLegacySingleKnowledgeBaseMap(
  map: Record<string, SessionKnowledgeBaseRef[] | undefined>
): Record<string, SessionKnowledgeBaseRef | undefined> {
  const legacy: Record<string, SessionKnowledgeBaseRef | undefined> = {}
  for (const [sessionId, list] of Object.entries(map)) {
    const first = list?.[0]
    if (first) {
      legacy[sessionId] = { id: first.id, name: first.name }
    }
  }
  return legacy
}

export const uiStore = createStore(
  persist(
    combine(
      {
        toasts: [] as Toast[],
        quote: '',
        realTheme: localStorage.getItem('initial-theme') === 'dark' ? 'dark' : ('light' as 'light' | 'dark'),
        messageListElement: null as RefObject<HTMLDivElement> | null,
        transcriptNavigation: null as TranscriptNavigation | null,
        messageScrollingAtTop: false,
        messageScrollingAtBottom: false,
        showSidebar: platform.type !== 'mobile' && !isSmallScreenViewport(),
        searchDialogScope: null as SearchDialogScope | null,
        openAboutDialog: false, // 是否展示相关信息的窗口
        inputBoxWebBrowsingMode: false,
        sessionWebBrowsingMap: {} as Record<string, boolean | undefined>,
        // Explicit Web Search preference for future new chats. Undefined keeps
        // the provider-specific default for users who have never changed it.
        newSessionWebBrowsingDefault: undefined as boolean | undefined,
        // Cache for current session's computed web browsing state (for keyboard shortcut)
        currentWebBrowsingDisplay: { sessionId: '', value: false } as { sessionId: string; value: boolean },
        sessionKnowledgeBaseMap: {} as Record<string, SessionKnowledgeBaseRef[] | undefined>,
        newSessionState: {} as {
          knowledgeBases?: SessionKnowledgeBaseRef[]
          webBrowsing?: boolean
          localWorkCapabilities?: LocalWorkCapabilityId[]
          // Working directories bound before the session is persisted; transferred into the
          // created session's settings on first submit (see routes/index.tsx).
          workingDirectories?: string[]
          agentFullAccess?: boolean
          commandApprovalMode?: CommandApprovalMode
        },
        // Last explicit command-approval / working-directory choices (from any chat).
        // New chats start from these so users don't re-configure every conversation.
        // Undefined = never chosen, so resolveCommandApprovalMode keeps its own default.
        newSessionCommandApprovalModeDefault: undefined as CommandApprovalMode | undefined,
        newSessionWorkingDirectoriesDefault: undefined as string[] | undefined,
        pictureShow: null as {
          picture: MessagePicture
          notice?: string
          extraButtons?: {
            onClick: () => void
            icon: React.ReactNode
          }[]
          onSave?: () => void
        } | null,
        widthFull: false, // Stored UI preference
        modelSelectorTab: undefined as 'all' | 'favorite' | undefined,
        showCopilotsInNewSession: false,
        sidebarWidth: null as number | null, // Custom sidebar width, null means use default
        collapsedSessionFolderIds: [] as string[],
        agentModeSmartSwitchingDefault: true,
        // Last mode the user explicitly picked in the mode panel; new chats start in this
        // mode so users don't have to re-select Work Mode for every conversation.
        agentModeLastSelected: 'off' as Extract<AgentModeValue, 'on' | 'off'>,
        sessionAgentModeMap: {} as Record<string, AgentModeEntry>,
        promptCacheBreakConfirmDismissed: {} as Record<string, boolean>,
        // License + quota period whose low-points reminder the user closed.
        lowQuotaReminderDismissedPeriod: null as string | null,
        sessionPanels: {} as Record<string, SessionPanelState | undefined>,
        // Width of the conversation side panel in px; null uses min(560px, 45%).
        sessionPanelWidth: null as number | null,
        sidebarBeforeBrowserFullscreen: null as FullscreenSidebarState['sidebarBeforeBrowserFullscreen'],
        floatingChatPlacement: DEFAULT_BUILT_IN_BROWSER_FLOATING_PLACEMENT as BuiltInBrowserFloatingPlacement,
        // Last auto-wrap choice on a code block; code blocks the user has not toggled follow it.
        codeBlockWrap: false,
      },
      (set, get) => ({
        addToast: (content: string, duration?: number | null, action?: Toast['action']) => {
          const newToast = { id: `toast:${uuidv4()}`, content, duration, action }
          set((state) => ({
            ...state,
            toasts: [...state.toasts, newToast],
          }))
          return newToast.id
        },
        removeToast: (id: string) => {
          set((state) => ({
            ...state,
            toasts: state.toasts.filter((toast) => toast.id !== id),
          }))
        },

        setQuote: (quote: string) => {
          set({ quote })
        },

        setShowSidebar: (showSidebar: boolean) => {
          set({ showSidebar, sidebarBeforeBrowserFullscreen: null })
        },

        clearSessionPanel: (sessionId: string) => {
          set((state) => {
            const sessionPanels = { ...state.sessionPanels }
            delete sessionPanels[sessionId]
            return {
              sessionPanels,
              ...restoreSidebarState(state, sessionId),
            }
          })
        },

        /**
         * Opens the conversation side panel (a bottom sheet on small screens), on `tab` when given;
         * `webTab` picks the browser tab of the `web` tab.
         */
        openSessionPanel: (sessionId: string, tab?: SessionPanelTab, webTab?: string) => {
          set((state) => {
            const current = state.sessionPanels[sessionId] ?? DEFAULT_SESSION_PANEL
            const nextTab = tab ?? current.tab
            const nextWebTab = webTab ?? current.webTab
            const leavingFullscreen = Boolean(current.browserFullscreen && nextTab !== 'web')
            return {
              ...(leavingFullscreen && restoreSidebarState(state, sessionId)),
              sessionPanels: {
                ...state.sessionPanels,
                [sessionId]: {
                  ...current,
                  open: true,
                  tab: nextTab,
                  webTab: nextWebTab,
                  browserFullscreen: leavingFullscreen ? false : current.browserFullscreen,
                  unseenWebTabs:
                    nextTab === 'web' ? current.unseenWebTabs.filter((id) => id !== nextWebTab) : current.unseenWebTabs,
                },
              },
            }
          })
        },

        closeSessionPanel: (sessionId: string) => {
          set((state) => {
            const current = state.sessionPanels[sessionId]
            if (!current?.open) return {}
            return {
              ...restoreSidebarState(state, sessionId),
              sessionPanels: {
                ...state.sessionPanels,
                [sessionId]: { ...current, open: false, browserFullscreen: false },
              },
            }
          })
        },

        /**
         * A browser tab the model is reading: brought forward when the panel is closed, marked
         * unseen when the panel shows something else.
         */
        revealSessionWebTab: (sessionId: string, webTab: string) => {
          set((state) => {
            const current = state.sessionPanels[sessionId] ?? DEFAULT_SESSION_PANEL
            if (!current.open) {
              const unseenWebTabs = current.unseenWebTabs.filter((id) => id !== webTab)
              return {
                sessionPanels: {
                  ...state.sessionPanels,
                  [sessionId]: { ...current, open: true, tab: 'web', webTab, unseenWebTabs },
                },
              }
            }
            const showing = current.tab === 'web' && current.webTab === webTab
            if (showing || current.unseenWebTabs.includes(webTab)) return {}
            return {
              sessionPanels: {
                ...state.sessionPanels,
                [sessionId]: { ...current, unseenWebTabs: [...current.unseenWebTabs, webTab] },
              },
            }
          })
        },

        /** Forgets a browser tab that closed; the panel moves to a neighbour or back to settings. */
        forgetSessionWebTab: (sessionId: string, webTab: string, neighbour?: string) => {
          set((state) => {
            const current = state.sessionPanels[sessionId]
            if (!current) return {}
            const showing = current.tab === 'web' && current.webTab === webTab
            const leavingFullscreen = Boolean(current.browserFullscreen && showing && !neighbour)
            return {
              ...(leavingFullscreen && restoreSidebarState(state, sessionId)),
              sessionPanels: {
                ...state.sessionPanels,
                [sessionId]: {
                  ...current,
                  // The neighbour that comes into view is seen.
                  unseenWebTabs: current.unseenWebTabs.filter((id) => id !== webTab && !(showing && id === neighbour)),
                  ...(showing
                    ? neighbour
                      ? { webTab: neighbour }
                      : { tab: 'settings', webTab: undefined, browserFullscreen: false }
                    : {}),
                },
              },
            }
          })
        },

        setBrowserFullscreen: (sessionId: string, fullscreen: boolean) => {
          set((state) => transitionBrowserFullscreen(state, sessionId, fullscreen))
        },

        toggleBrowserFullscreen: (sessionId: string) => {
          set((state) =>
            transitionBrowserFullscreen(state, sessionId, !state.sessionPanels[sessionId]?.browserFullscreen)
          )
        },

        collapseSidebarForBrowserFullscreen: (sessionId: string) => {
          set((state) => collapseSidebarState(state, sessionId))
        },

        restoreSidebarAfterBrowserFullscreen: (sessionId: string) => {
          set((state) => restoreSidebarState(state, sessionId))
        },

        setFullscreenChatDock: (sessionId: string, dock: FullscreenChatDockMode) => {
          set((state) => {
            const current = state.sessionPanels[sessionId] ?? DEFAULT_SESSION_PANEL
            return {
              sessionPanels: {
                ...state.sessionPanels,
                [sessionId]: {
                  ...current,
                  fullscreenChatDock: dock,
                },
              },
            }
          })
        },

        setSessionPanelWidth: (sessionPanelWidth: number | null) => {
          set({ sessionPanelWidth })
        },

        setFloatingChatPlacement: (next: Partial<BuiltInBrowserFloatingPlacement>) => {
          set((state) => {
            const merged: BuiltInBrowserFloatingPlacement = {
              verticalSnap: next.verticalSnap ?? state.floatingChatPlacement.verticalSnap,
              horizontalRatio: Math.min(
                1,
                Math.max(0, next.horizontalRatio ?? state.floatingChatPlacement.horizontalRatio)
              ),
              customWidth: next.customWidth === undefined ? state.floatingChatPlacement.customWidth : next.customWidth,
            }
            return { floatingChatPlacement: merged }
          })
        },

        setCodeBlockWrap: (codeBlockWrap: boolean) => {
          set({ codeBlockWrap })
        },

        setSearchDialogScope: (searchDialogScope: SearchDialogScope | null) => {
          set({ searchDialogScope })
        },

        setOpenAboutDialog: (openAboutDialog: boolean) => {
          set({ openAboutDialog })
        },

        setInputBoxWebBrowsingMode: (inputBoxWebBrowsingMode: boolean) => {
          set({ inputBoxWebBrowsingMode })
        },

        setPictureShow: (pictureShow: ReturnType<typeof get>['pictureShow']) => {
          set({ pictureShow })
        },

        setWidthFull: (widthFull: boolean) => {
          set({ widthFull })
        },

        setMessageListElement: (messageListElement: RefObject<HTMLDivElement> | null) => {
          set({ messageListElement })
        },

        setTranscriptNavigation: (transcriptNavigation: TranscriptNavigation | null) => {
          set({ transcriptNavigation })
        },

        setMessageScrollingAtTop: (messageScrollingAtTop: boolean) => {
          set({ messageScrollingAtTop })
        },

        setMessageScrollingAtBottom: (messageScrollingAtBottom: boolean) => {
          set({ messageScrollingAtBottom })
        },

        setSessionKnowledgeBases: (sessionId: string, knowledgeBases: SessionKnowledgeBaseRef[]) => {
          const normalized = normalizeSessionKnowledgeBases(knowledgeBases)
          set((state) => {
            const newMap = { ...state.sessionKnowledgeBaseMap }
            if (normalized.length === 0) {
              delete newMap[sessionId]
            } else {
              newMap[sessionId] = normalized
            }
            return { sessionKnowledgeBaseMap: newMap }
          })
        },

        toggleSessionKnowledgeBase: (sessionId: string, knowledgeBase: SessionKnowledgeBaseRef) => {
          const id = parsePositiveIntId(knowledgeBase.id)
          if (id === null) {
            return
          }
          set((state) => {
            const existing = normalizeSessionKnowledgeBases(state.sessionKnowledgeBaseMap[sessionId])
            const exists = existing.some((item) => item.id === id)
            const next = exists
              ? existing.filter((item) => item.id !== id)
              : [...existing, { id, name: knowledgeBase.name }]
            const newMap = { ...state.sessionKnowledgeBaseMap }
            if (next.length === 0) {
              delete newMap[sessionId]
            } else {
              newMap[sessionId] = next
            }
            return { sessionKnowledgeBaseMap: newMap }
          })
        },

        addSessionKnowledgeBase: (sessionId: string, knowledgeBase: SessionKnowledgeBaseRef) => {
          const id = parsePositiveIntId(knowledgeBase.id)
          if (id === null) {
            return
          }
          set((state) => {
            const existing = normalizeSessionKnowledgeBases(state.sessionKnowledgeBaseMap[sessionId])
            const filtered = existing.filter((item) => item.id !== id)
            return {
              sessionKnowledgeBaseMap: {
                ...state.sessionKnowledgeBaseMap,
                [sessionId]: [...filtered, { id, name: knowledgeBase.name }],
              },
            }
          })
        },

        pruneDeletedKnowledgeBase: (knowledgeBaseId: number) => {
          const id = parsePositiveIntId(knowledgeBaseId)
          if (id === null) {
            return
          }
          set((state) => {
            const nextMap: Record<string, SessionKnowledgeBaseRef[] | undefined> = {}
            for (const [sessionId, list] of Object.entries(state.sessionKnowledgeBaseMap)) {
              const filtered = normalizeSessionKnowledgeBases(list).filter((item) => item.id !== id)
              if (filtered.length > 0) {
                nextMap[sessionId] = filtered
              }
            }
            const nextDraftKbs = normalizeSessionKnowledgeBases(state.newSessionState.knowledgeBases).filter(
              (item) => item.id !== id
            )
            return {
              sessionKnowledgeBaseMap: nextMap,
              newSessionState: {
                ...state.newSessionState,
                knowledgeBases: nextDraftKbs.length > 0 ? nextDraftKbs : undefined,
              },
            }
          })
        },

        removeSessionKnowledgeBase: (sessionId: string, knowledgeBaseId?: number) => {
          set((state) => {
            const newMap = { ...state.sessionKnowledgeBaseMap }
            if (knowledgeBaseId === undefined) {
              delete newMap[sessionId]
              return { sessionKnowledgeBaseMap: newMap }
            }
            const next = normalizeSessionKnowledgeBases(newMap[sessionId]).filter((item) => item.id !== knowledgeBaseId)
            if (next.length === 0) {
              delete newMap[sessionId]
            } else {
              newMap[sessionId] = next
            }
            return { sessionKnowledgeBaseMap: newMap }
          })
        },

        getSessionWebBrowsing: (sessionId: string) => {
          return get().sessionWebBrowsingMap[sessionId]
        },

        setSessionWebBrowsing: (sessionId: string, enabled: boolean) => {
          set((state) => ({
            sessionWebBrowsingMap: updateSessionWebBrowsingMap(state.sessionWebBrowsingMap, sessionId, enabled),
            newSessionWebBrowsingDefault: enabled,
            // Update cache if it's for the current session (avoid race condition with kbd shortcut)
            currentWebBrowsingDisplay:
              state.currentWebBrowsingDisplay.sessionId === sessionId
                ? { sessionId, value: enabled }
                : state.currentWebBrowsingDisplay,
          }))
        },

        clearSessionWebBrowsing: (sessionId: string = 'new') => {
          set((state) => {
            const newMap = { ...state.sessionWebBrowsingMap }
            delete newMap[sessionId]
            // Clear cache if it's for the cleared session
            const updates: {
              sessionWebBrowsingMap: typeof newMap
              currentWebBrowsingDisplay?: typeof state.currentWebBrowsingDisplay
            } = { sessionWebBrowsingMap: newMap }
            if (state.currentWebBrowsingDisplay.sessionId === sessionId) {
              updates.currentWebBrowsingDisplay = { sessionId: '', value: false }
            }
            return updates
          })
        },

        // Update the cached display value (for kbd shortcut to work)
        updateCurrentWebBrowsingDisplay: (sessionId: string, value: boolean) => {
          set({ currentWebBrowsingDisplay: { sessionId, value } })
        },

        // Toggle web browsing for a session using the cached display value
        toggleSessionWebBrowsing: (sessionId: string) => {
          const { currentWebBrowsingDisplay } = get()
          // Use cached display value if it matches the session, otherwise fallback to stored value
          const currentValue =
            currentWebBrowsingDisplay.sessionId === sessionId
              ? currentWebBrowsingDisplay.value
              : (get().sessionWebBrowsingMap[sessionId] ?? false)
          const newValue = !currentValue
          set((state) => ({
            sessionWebBrowsingMap: updateSessionWebBrowsingMap(state.sessionWebBrowsingMap, sessionId, newValue),
            newSessionWebBrowsingDefault: newValue,
            // Update cache to keep it in sync
            currentWebBrowsingDisplay: { sessionId, value: newValue },
          }))
        },

        setNewSessionState: (
          newSessionState:
            | ReturnType<typeof get>['newSessionState']
            | ((prev: ReturnType<typeof get>['newSessionState']) => ReturnType<typeof get>['newSessionState'])
        ) => {
          set({
            newSessionState:
              typeof newSessionState === 'function' ? newSessionState(get().newSessionState) : newSessionState,
          })
        },

        setNewSessionCommandApprovalModeDefault: (mode: CommandApprovalMode) => {
          set({ newSessionCommandApprovalModeDefault: mode })
        },

        setNewSessionWorkingDirectoriesDefault: (directories: string[]) => {
          set({ newSessionWorkingDirectoriesDefault: directories })
        },

        setShowCopilotsInNewSession: (showCopilotsInNewSession: boolean) => {
          set({ showCopilotsInNewSession })
        },

        setSidebarWidth: (sidebarWidth: number | null) => {
          set({ sidebarWidth })
        },

        setSessionFolderCollapsed: (folderId: string, collapsed: boolean) => {
          set((state) => {
            const others = state.collapsedSessionFolderIds.filter((id) => id !== folderId)
            return { collapsedSessionFolderIds: collapsed ? [...others, folderId] : others }
          })
        },

        setModelSelectorTab: (tab: string | null) => {
          if (tab === 'all' || tab === 'favorite') {
            set({ modelSelectorTab: tab })
          }
        },

        setAgentModeSmartSwitchingDefault: (enabled: boolean) => {
          set({ agentModeSmartSwitchingDefault: enabled })
        },

        setAgentModeLastSelected: (mode: Extract<AgentModeValue, 'on' | 'off'>) => {
          set({ agentModeLastSelected: mode })
        },

        clearSessionAgentMode: (sessionId?: string) => {
          if (sessionId) {
            set((state) => {
              const newMap = { ...state.sessionAgentModeMap }
              delete newMap[sessionId]
              return { sessionAgentModeMap: newMap }
            })
          } else {
            set({ sessionAgentModeMap: {} })
          }
        },
      })
    ),
    {
      name: 'ui-store',
      version: 1,
      migrate: (persistedState) => {
        const state = persistedState as { modelSelectorTab?: string }
        // Version 0 persisted All even if the user never chose a tab.
        return { ...state, modelSelectorTab: state.modelSelectorTab === 'favorite' ? 'favorite' : undefined }
      },
      partialize: (state) => ({
        widthFull: state.widthFull,
        modelSelectorTab: state.modelSelectorTab,
        showCopilotsInNewSession: state.showCopilotsInNewSession,
        sidebarWidth: state.sidebarWidth,
        collapsedSessionFolderIds: state.collapsedSessionFolderIds,
        agentModeSmartSwitchingDefault: state.agentModeSmartSwitchingDefault,
        agentModeLastSelected: state.agentModeLastSelected,
        newSessionWebBrowsingDefault: state.newSessionWebBrowsingDefault,
        newSessionCommandApprovalModeDefault: state.newSessionCommandApprovalModeDefault,
        newSessionWorkingDirectoriesDefault: state.newSessionWorkingDirectoriesDefault,
        sessionWebBrowsingMap: state.sessionWebBrowsingMap,
        sessionKnowledgeBaseMap: serializeLegacySingleKnowledgeBaseMap(state.sessionKnowledgeBaseMap),
        sessionKnowledgeBasesMap: state.sessionKnowledgeBaseMap,
        promptCacheBreakConfirmDismissed: state.promptCacheBreakConfirmDismissed,
        lowQuotaReminderDismissedPeriod: state.lowQuotaReminderDismissedPeriod,
        sessionPanelWidth: state.sessionPanelWidth,
        codeBlockWrap: state.codeBlockWrap,
      }),
      merge: (persistedState, currentState) => {
        const persisted =
          persistedState && typeof persistedState === 'object' && !Array.isArray(persistedState)
            ? (persistedState as Partial<typeof currentState> & {
                sessionKnowledgeBaseMap?: unknown
                sessionKnowledgeBasesMap?: unknown
              })
            : {}
        const rawKbMap =
          persisted.sessionKnowledgeBasesMap !== undefined
            ? persisted.sessionKnowledgeBasesMap
            : persisted.sessionKnowledgeBaseMap
        const { sessionKnowledgeBasesMap: _ignored, ...restPersisted } = persisted
        return {
          ...currentState,
          ...restPersisted,
          sessionKnowledgeBaseMap: normalizeSessionKnowledgeBaseMap(rawKbMap),
        }
      },
      storage: safeStorage,
    }
  )
)

export function useUIStore<U>(selector: Parameters<typeof useStore<typeof uiStore, U>>[1]) {
  return useStore<typeof uiStore, U>(uiStore, selector)
}
