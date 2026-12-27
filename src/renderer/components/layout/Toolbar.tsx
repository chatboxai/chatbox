import type { SessionHeader } from '@chatbox/core/ports'
import { isActionAvailableInMode, resolveSessionMode } from '@chatbox/core/session/mode-policy'
import NiceModal from '@ebay/nice-modal-react'
import { Flex } from '@mantine/core'
import { TestId } from '@shared/automation/testids'
import {
  IconCode,
  IconCopy,
  IconDeviceFloppy,
  IconDots,
  IconHistory,
  IconId,
  IconLayoutSidebarRight,
  IconSearch,
  IconSettings,
  IconTrash,
} from '@tabler/icons-react'
import { useCallback, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { rendererApplication } from '@/app/renderer-application'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIsLargeScreen, useIsSmallScreen } from '@/hooks/useScreenChange'
import { getRouter } from '@/navigation'
import { copyToClipboard } from '@/packages/navigator'
import { confirmSessionDeletion } from '@/presentation/session/session-deletion-confirmation'
import { useSessionAgentMode } from '@/stores/session/agent-mode'
import {
  clear as clearSession,
  copyAndSwitchSession,
  deleteSession,
  isSessionCopyInFlight,
  subscribeSessionCopies,
} from '@/stores/session/crud'
import { exportSessionJson } from '@/stores/session/export'
import * as toastActions from '@/stores/toastActions'
import { useUIStore } from '@/stores/uiStore'
import ActionMenu, { type ActionMenuItemProps, type ActionMenuProps } from '../ActionMenu'
import { IconButton } from '../common/IconButton'
import Broom from '../icons/Broom'
import LayoutExpand from '../icons/LayoutExpand'
import LayoutShrink from '../icons/LayoutShrink'
import { toggleSessionPanel } from '../session/SessionSidePanel'

/**
 * Conversation menu (width, thread history, duplicate, export, clear, delete) opened from `children`.
 * Wide layouts trigger it from the ⋯ button in the title bar; small screens from the header title.
 */
export function SessionMenu({
  session,
  children,
  onEditSettings,
}: {
  session: SessionHeader
  children: ActionMenuProps['children']
  /** Adds a conversation settings entry at the top, for layouts without the title's edit button. */
  onEditSettings?: () => void
}) {
  const { t } = useTranslation()
  const sessionId = session.id
  const isLargeScreen = useIsLargeScreen()
  const isSmallScreen = useIsSmallScreen()

  const openSessionPanel = useUIStore((s) => s.openSessionPanel)
  const setSearchDialogScope = useUIStore((s) => s.setSearchDialogScope)
  const widthFull = useUIStore((s) => s.widthFull)
  const setWidthFull = useUIStore((s) => s.setWidthFull)
  const agentModeEntry = useSessionAgentMode(sessionId)
  const { threads } = rendererApplication.sessionHooks.useSessionThreads(sessionId)
  const showThreadHistory =
    isActionAvailableInMode('thread-history', resolveSessionMode(agentModeEntry.value)) || threads.length > 1

  const handleExportAndSave = () => {
    NiceModal.show('export-chat')
  }
  const handleSessionClean = () => {
    void clearSession(sessionId)
  }
  const handleSessionDelete = async () => {
    if (!(await confirmSessionDeletion(sessionId))) {
      return
    }
    try {
      await deleteSession(sessionId)
      getRouter().navigate({ to: '/', replace: true })
    } catch (error) {
      console.error('Failed to delete session:', error)
    }
  }

  const handleViewSessionJson = useCallback(async () => {
    const json = await exportSessionJson(sessionId)
    if (json) {
      await NiceModal.show('json-viewer', { title: t('Session Raw JSON'), data: JSON.parse(json) })
    }
  }, [sessionId, t])

  const copying = useSyncExternalStore(subscribeSessionCopies, () => isSessionCopyInFlight(sessionId))
  const handleCopySession = useCallback(async () => {
    if (isSessionCopyInFlight(sessionId)) return
    const progressToast = toastActions.add(t('Duplicating conversation…'), null)
    try {
      await copyAndSwitchSession(sessionId)
    } catch (error) {
      console.error('Failed to duplicate conversation:', error)
      toastActions.add(t('Failed to duplicate conversation'))
    } finally {
      toastActions.remove(progressToast)
    }
  }, [sessionId, t])

  const handleCopySessionId = useCallback(() => {
    copyToClipboard(sessionId)
    toastActions.add(t('copied to clipboard'), 2000)
  }, [sessionId, t])

  const items: ActionMenuItemProps[] = [
    ...(onEditSettings
      ? [
          {
            text: t('Conversation Settings'),
            icon: IconSettings,
            onClick: onEditSettings,
          },
        ]
      : []),
    ...(isLargeScreen
      ? [
          {
            text: widthFull ? t('Standard Width') : t('Full Width'),
            icon: widthFull ? LayoutExpand : LayoutShrink,
            testId: TestId.session.widthToggle,
            onClick: () => setWidthFull(!widthFull),
          },
        ]
      : []),
    ...(!isSmallScreen
      ? [
          {
            text: t('Search in Conversation'),
            icon: IconSearch,
            onClick: () => setSearchDialogScope('current-session'),
          },
        ]
      : []),
    ...(showThreadHistory
      ? [
          {
            text: t('Thread History'),
            icon: IconHistory,
            testId: TestId.session.threadHistory,
            onClick: () => openSessionPanel(sessionId, 'threads'),
          },
        ]
      : []),
    { divider: true },
    {
      text: t('Duplicate Conversation'),
      icon: IconCopy,
      testId: TestId.session.duplicate,
      disabled: copying,
      onClick: handleCopySession,
    },
    {
      text: t('Copy Conversation ID'),
      icon: IconId,
      onClick: handleCopySessionId,
    },
    {
      text: t('Export Chat'),
      icon: IconDeviceFloppy,
      testId: TestId.session.export,
      onClick: handleExportAndSave,
    },
    ...(process.env.NODE_ENV === 'development'
      ? [
          {
            text: t('View Session JSON'),
            icon: IconCode,
            onClick: handleViewSessionJson,
          },
        ]
      : []),
    { divider: true },
    {
      doubleCheck: {
        color: 'chatbox-error',
      },
      text: t('Clear All Messages'),
      icon: Broom,
      color: 'chatbox-primary',
      testId: TestId.session.clearMessages,
      confirmTestId: TestId.session.clearMessagesConfirm,
      onClick: handleSessionClean,
    },
    {
      doubleCheck: {
        color: 'chatbox-error',
      },
      text: t('Delete Current Session'),
      icon: IconTrash,
      color: 'chatbox-primary',
      testId: TestId.session.delete,
      confirmTestId: TestId.session.deleteConfirm,
      onClick: handleSessionDelete,
    },
  ]

  return (
    <ActionMenu position="bottom-end" contentTestId={TestId.session.headerMenu} items={items}>
      {children}
    </ActionMenu>
  )
}

/** Opens or closes the conversation side panel (⌘\\ / Ctrl+\\). */
function SessionPanelToggle({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation()
  const open = useUIStore((s) => s.sessionPanels[sessionId]?.open ?? false)
  const label = t('Conversation panel')
  const shortcut = navigator.platform.toLowerCase().includes('mac') ? '⌘\\' : 'Ctrl+\\'
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <IconButton
          icon={IconLayoutSidebarRight}
          size="sm"
          aria-label={label}
          aria-pressed={open}
          data-testid={TestId.sessionPanel.toggle}
          color={open ? 'chatbox-brand' : 'chatbox-secondary'}
          onClick={() => toggleSessionPanel(sessionId)}
        />
      </TooltipTrigger>
      <TooltipContent>
        {label} {shortcut}
      </TooltipContent>
    </Tooltip>
  )
}

/** Title bar actions for a conversation. */
export default function Toolbar({ session }: { session: SessionHeader }) {
  const { t } = useTranslation()
  return (
    <Flex align="center" className="controls">
      <SessionPanelToggle sessionId={session.id} />
      <SessionMenu session={session}>
        <IconButton icon={IconDots} size="sm" aria-label={t('More')} data-testid={TestId.session.headerMenuTrigger} />
      </SessionMenu>
    </Flex>
  )
}
