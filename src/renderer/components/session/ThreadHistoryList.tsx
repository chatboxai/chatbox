import { resolveSessionMode } from '@chatbox/core/session/mode-policy'
import NiceModal from '@ebay/nice-modal-react'
import { ActionIcon, Badge, Button, Flex, Loader, Text } from '@mantine/core'
import { TestId } from '@shared/automation/testids'
import type { SessionHeader, SessionThreadBrief } from '@shared/types'
import { IconDots, IconEdit, IconFileExport, IconSwitch, IconTrash } from '@tabler/icons-react'
import clsx from 'clsx'
import { useAtomValue } from 'jotai'
import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useIsSmallScreen } from '@/hooks/useScreenChange'
import { currentSessionIdAtom } from '@/stores/atoms'
import { uiStore } from '@/stores/uiStore'
import { rendererApplication } from '@/app/renderer-application'
import { useSessionAgentMode } from '@/stores/session/agent-mode'
import { removeThread, switchThread as switchThreadAction } from '@/stores/session/threads'
import ActionMenu from '../ActionMenu'
import { ScalableIcon } from '../common/ScalableIcon'

/**
 * Threads of the conversation, newest last. Selecting one scrolls to it.
 * Hosted by the side panel and the small-screen conversation sheet.
 */
export default function ThreadHistoryList({
  session,
  onNavigate,
  inlineMenus,
}: {
  session: SessionHeader
  onNavigate?: () => void
  /** Renders thread menus inside the list, for hosts such as a modal sheet that block the page outside. */
  inlineMenus?: boolean
}) {
  const { t } = useTranslation()
  const agentModeEntry = useSessionAgentMode(session.id)
  const sessionMode = resolveSessionMode(agentModeEntry.value)

  const query = rendererApplication.sessionHooks.useSessionThreads(session.id)
  const threadList = useMemo(
    () =>
      query.threads.map((thread) => ({
        id: thread.threadId,
        name: thread.name ?? session.name,
        messageCount: thread.summary?.messageCount,
        firstMessageId: thread.rootMessageId ?? undefined,
        createdAtLabel: new Date(thread.createdAt).toLocaleDateString(),
      })),
    [query.threads, session.name]
  )
  const gotoThreadMessage = useCallback(
    (threadId: string) => {
      const navigation = uiStore.getState().transcriptNavigation
      if (navigation?.sessionId === session.id) void navigation.viewThread(threadId)
      onNavigate?.()
    },
    [session.id, onNavigate]
  )

  const handleSwitchThread = useCallback(
    (threadId: string) => {
      void switchThreadAction(session.id, threadId)
      onNavigate?.()
    },
    [session.id, onNavigate]
  )
  const handleExportThread = useCallback(
    (threadId: string) => {
      onNavigate?.()
      void NiceModal.show('export-chat', { thread: { sessionId: session.id, threadId } })
    },
    [session.id, onNavigate]
  )

  if (query.isLoading) return <Loader size="xs" />
  if (query.isError) return <Button onClick={() => void query.refetch()}>{t('Try Again')}</Button>
  if (threadList.length === 0) {
    return (
      <Text fz={13} c="chatbox-tertiary" ta="center" py="xl">
        {t('No threads yet')}
      </Text>
    )
  }

  return (
    <div className="flex flex-col gap-0.5" data-testid={TestId.session.threadHistoryList}>
      {threadList.map((thread) => (
        <ThreadItem
          key={thread.id}
          thread={thread}
          goto={gotoThreadMessage}
          switchThread={handleSwitchThread}
          exportThread={handleExportThread}
          allowStructureActions={sessionMode === 'chat'}
          sessionId={session.id}
          inlineMenu={inlineMenus}
        />
      ))}
      {query.hasNextPage && (
        <Button variant="subtle" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
          {t('Load More')}
        </Button>
      )}
    </div>
  )
}

function ThreadItem(props: {
  thread: Omit<SessionThreadBrief, 'firstMessageId' | 'messageCount'> & {
    firstMessageId?: string
    messageCount?: number
  }
  goto(threadId: string): void
  switchThread(threadId: string): void
  exportThread(threadId: string): void
  allowStructureActions: boolean
  sessionId: string
  inlineMenu?: boolean
}) {
  const { t } = useTranslation()
  const { thread, goto, switchThread, exportThread, allowStructureActions, sessionId, inlineMenu } = props
  const threadName = thread.name || t('New Thread')
  const currentSessionId = useAtomValue(currentSessionIdAtom)
  const isSmallScreen = useIsSmallScreen()

  const [menuOpened, setMenuOpened] = useState(false)

  const onEditButtonClick = useCallback(() => {
    void NiceModal.show('thread-name-edit', { sessionId: currentSessionId, threadId: thread.id })
  }, [currentSessionId, thread.id])

  const onSwitchButtonClick = useCallback(() => {
    switchThread(thread.id)
  }, [switchThread, thread.id])

  return (
    <Flex
      gap="sm"
      align="center"
      onClick={() => {
        goto(thread.id)
      }}
      className={clsx(
        'group/thread-item cursor-pointer rounded-md px-2 hover:bg-chatbox-background-gray-secondary',
        isSmallScreen ? 'min-h-11' : 'min-h-8'
      )}
    >
      <Badge color="chatbox-tertiary" size="xs">
        {thread.messageCount}
      </Badge>
      {/* <Text size="xs" c="chatbox-tertiary">
        {thread.messageCount}
      </Text> */}
      <Text fz={isSmallScreen ? 14 : 13} lineClamp={1} flex={1}>
        {threadName} ({thread.createdAtLabel})
      </Text>
      <ActionMenu
        position="bottom"
        type="desktop"
        withinPortal={!inlineMenu}
        items={[
          { text: t('Edit Thread Name'), icon: IconEdit, onClick: onEditButtonClick },
          { text: t('Export Chat'), icon: IconFileExport, onClick: () => exportThread(thread.id) },
          ...(allowStructureActions
            ? [
                { text: t('Switch'), icon: IconSwitch, onClick: onSwitchButtonClick },
                {
                  divider: true as const,
                },
                {
                  doubleCheck: true,
                  text: t('Delete'),
                  icon: IconTrash,
                  onClick: () => {
                    if (!currentSessionId) {
                      return
                    }
                    return removeThread(sessionId, thread.id)
                  },
                },
              ]
            : []),
        ]}
        opened={menuOpened}
        onChange={(opened) => setMenuOpened(opened)}
      >
        <ActionIcon
          variant="transparent"
          color="chatbox-primary"
          className={isSmallScreen || menuOpened ? '' : 'group-hover/thread-item:visible invisible'}
          onClick={(e) => e.stopPropagation()}
        >
          <ScalableIcon icon={IconDots} />
        </ActionIcon>
      </ActionMenu>
    </Flex>
  )
}
