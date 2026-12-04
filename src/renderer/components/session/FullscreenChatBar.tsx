import { Loader, Text } from '@mantine/core'
import { TestId } from '@shared/automation/testids'
import type { BuiltInBrowserFloatingVerticalSnap } from '@shared/built-in-browser'
import {
  IconAlertCircle,
  IconArrowsMaximize,
  IconArrowsMinimize,
  IconChevronDown,
  IconChevronUp,
  IconGripVertical,
  IconLayoutColumns,
  IconMessageCircle,
} from '@tabler/icons-react'
import clsx from 'clsx'
import type { PointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ICON_SIZE, ICON_STROKE_WIDTH, IconButton } from '@/components/common/IconButton'
import { ScalableIcon } from '@/components/common/ScalableIcon'
import { AppTooltip as Tooltip } from '@/components/ui/tooltip'
import { GLASS_TINT_CLASS } from '@/lib/glass-surface'
import type { SessionActivity } from '@/stores/sessionActivityStore'
import type { FullscreenChatDockMode } from '@/stores/uiStore'

export interface FullscreenChatBarProps {
  dockMode: Exclude<FullscreenChatDockMode, 'input'>
  activity: SessionActivity
  hasPendingAction: boolean
  sessionTitle?: string
  verticalSnap?: BuiltInBrowserFloatingVerticalSnap
  onDockModeChange: (mode: FullscreenChatDockMode) => void
  onExitFullscreen: () => void
  onHeaderPointerDown?: (event: PointerEvent<HTMLDivElement>) => void
}

function StatusIcon({ activity, hasPendingAction }: { activity: SessionActivity; hasPendingAction: boolean }) {
  if (hasPendingAction) {
    return (
      <ScalableIcon
        icon={IconAlertCircle}
        size={14}
        strokeWidth={ICON_STROKE_WIDTH}
        className="shrink-0 text-chatbox-tint-warning"
      />
    )
  }
  if (activity === 'generating') {
    return <Loader size={12} color="chatbox-brand" className="shrink-0" />
  }
  if (activity === 'failed') {
    return (
      <ScalableIcon
        icon={IconAlertCircle}
        size={14}
        strokeWidth={ICON_STROKE_WIDTH}
        className="shrink-0 text-chatbox-tint-error"
      />
    )
  }
  return (
    <ScalableIcon
      icon={IconMessageCircle}
      size={14}
      strokeWidth={ICON_STROKE_WIDTH}
      className="shrink-0 text-chatbox-tint-tertiary"
    />
  )
}

export function FullscreenChatBar({
  dockMode,
  activity,
  hasPendingAction,
  sessionTitle,
  verticalSnap = 'bottom',
  onDockModeChange,
  onExitFullscreen,
  onHeaderPointerDown,
}: FullscreenChatBarProps) {
  const { t } = useTranslation()
  const isExpanded = dockMode === 'expanded'
  const statusTone = hasPendingAction
    ? 'text-chatbox-tint-warning'
    : activity === 'failed'
      ? 'text-chatbox-tint-error'
      : 'text-chatbox-tint-secondary'

  const statusBadge = hasPendingAction
    ? t('Waiting for approval')
    : activity === 'generating'
      ? t('Generating...')
      : activity === 'failed'
        ? t('Generation Failed')
        : ''

  return (
    <div
      data-testid={TestId.sessionPanel.fullscreenChatBar}
      data-dock-mode={dockMode}
      onPointerDown={onHeaderPointerDown}
      className={clsx(
        'flex h-11 shrink-0 select-none items-center justify-between gap-2 border-0 border-b border-solid border-chatbox-border-primary bg-chatbox-background-secondary px-3',
        onHeaderPointerDown && 'cursor-grab active:cursor-grabbing',
        GLASS_TINT_CLASS
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {onHeaderPointerDown && (
          <ScalableIcon
            icon={IconGripVertical}
            size={14}
            strokeWidth={ICON_STROKE_WIDTH}
            className="shrink-0 text-chatbox-tint-tertiary"
          />
        )}
        <StatusIcon activity={activity} hasPendingAction={hasPendingAction} />
        <Text span fz={13} fw={600} truncate="end" className="min-w-0 text-chatbox-tint-primary">
          {sessionTitle || t('Chat')}
        </Text>
        {statusBadge && (
          <Text span fz={12} fw={hasPendingAction ? 600 : 400} className={clsx('shrink-0', statusTone)}>
            {statusBadge}
          </Text>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Tooltip
          label={isExpanded ? t('Restore chat panel size') : t('Enlarge chat panel')}
          position="bottom"
          withArrow
        >
          <IconButton
            icon={isExpanded ? IconArrowsMinimize : IconArrowsMaximize}
            iconSize={ICON_SIZE.inline}
            className="shrink-0"
            aria-label={isExpanded ? t('Restore chat panel size') : t('Enlarge chat panel')}
            data-testid={TestId.sessionPanel.fullscreenChatExpand}
            onClick={() => onDockModeChange(isExpanded ? 'panel' : 'expanded')}
          />
        </Tooltip>
        <Tooltip label={t('Side-by-side layout')} position="bottom" withArrow>
          <IconButton
            icon={IconLayoutColumns}
            iconSize={ICON_SIZE.inline}
            className="shrink-0"
            aria-label={t('Side-by-side layout')}
            data-testid={TestId.sessionPanel.fullscreenChatSplitLayout}
            onClick={onExitFullscreen}
          />
        </Tooltip>
        <Tooltip label={t('Hide chat messages')} position="bottom" withArrow>
          <IconButton
            icon={dockMode === 'panel' && verticalSnap === 'top' ? IconChevronUp : IconChevronDown}
            iconSize={ICON_SIZE.inline}
            className="shrink-0"
            aria-label={t('Hide chat messages')}
            data-testid={TestId.sessionPanel.fullscreenChatCollapse}
            onClick={() => onDockModeChange('input')}
          />
        </Tooltip>
      </div>
    </div>
  )
}
