import { Button, Flex, Highlight, Stack, Text, UnstyledButton } from '@mantine/core'
import type { CopilotDetail } from '@shared/types'
import {
  IconCheck,
  IconDots,
  IconEdit,
  IconMessageCircle,
  IconPinned,
  IconPinnedFilled,
  IconPlus,
  IconTrash,
} from '@tabler/icons-react'
import { useNavigate } from '@tanstack/react-router'
import { type ReactNode, useState } from 'react'
import { useTranslation } from 'react-i18next'
import ActionMenu from '@/components/ActionMenu'
import { ICON_SIZE, ICON_STROKE_WIDTH, IconButton } from '@/components/common/IconButton'
import { ScalableIcon } from '@/components/common/ScalableIcon'
import { useMyCopilots } from '@/hooks/useCopilots'
import { useIsSmallScreen } from '@/hooks/useScreenChange'
import * as remote from '@/packages/remote'
import CopilotAvatar from './CopilotAvatar'
import CopilotDetailModal from './CopilotDetailModal'
import { addFeaturedCopilot, confirmRemoveFeaturedCopilot, openCopilotEditor } from './copilotActions'

export interface CopilotItemProps {
  copilot: CopilotDetail
  type?: 'local' | 'remote'
  highlightTerm?: string
}

/** Controls that stay hidden until the card is hovered, except on touch screens that cannot hover. */
const HOVER_REVEAL_CLASS =
  'opacity-0 max-md:opacity-100 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 [@media(hover:none)]:opacity-100'

/** Search matches use the brand tint rather than the browser's yellow mark. */
const HIGHLIGHT_STYLES = {
  backgroundColor: 'var(--chatbox-background-brand-secondary-hover)',
  color: 'inherit',
  borderRadius: 2,
}

/** Grouped list that holds copilot rows on small screens, with the settings list's border and separators. */
export function CopilotRowGroup({ children }: { children: ReactNode }) {
  return (
    <div className="divide-y divide-solid divide-x-0 divide-chatbox-background-gray-secondary overflow-hidden rounded-xl border border-solid border-chatbox-border-primary bg-chatbox-background-primary">
      {children}
    </div>
  )
}

/** Copilot list: a card grid on wide layouts, one grouped list of rows on small screens. */
export function CopilotCollection({ children }: { children: ReactNode }) {
  const isSmallScreen = useIsSmallScreen()
  if (isSmallScreen) return <CopilotRowGroup>{children}</CopilotRowGroup>
  return <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">{children}</div>
}

function TagChip({ tag }: { tag: string }) {
  const { t } = useTranslation()
  return (
    <Text
      span
      fz={12}
      lh="18px"
      c="chatbox-secondary"
      px={6}
      className="flex-none rounded bg-chatbox-background-gray-secondary"
    >
      {t(tag)}
    </Text>
  )
}

export function CopilotItem({ copilot, type = 'local', highlightTerm = '' }: CopilotItemProps) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const isSmallScreen = useIsSmallScreen()
  const store = useMyCopilots()
  const [detailOpened, setDetailOpened] = useState(false)
  const { name, description, prompt, tags } = copilot
  const added = type === 'remote' && store.copilots.some((item) => item.id === copilot.id)

  const handleUse = (detail: CopilotDetail) => {
    void remote
      .recordCopilotUsage({ id: detail.id, action: 'use_copilot' })
      .catch((error) => console.warn('[recordCopilotUsage] failed', error))

    navigate({ to: '/', search: { copilot: JSON.stringify(detail) } })
  }

  const removeAdded = () => void confirmRemoveFeaturedCopilot(copilot, store)

  const menuItems = [
    {
      text: t('Edit'),
      icon: IconEdit,
      onClick: () => openCopilotEditor(copilot, store),
    },
    copilot.starred
      ? {
          text: t('Unpin'),
          icon: IconPinnedFilled,
          onClick: () => store.addOrUpdate({ ...copilot, starred: false }),
        }
      : {
          text: t('Pin'),
          icon: IconPinned,
          onClick: () => store.addOrUpdate({ ...copilot, starred: true }),
        },
    { divider: true as const },
    {
      doubleCheck: true,
      text: t('Delete'),
      icon: IconTrash,
      onClick: () => store.remove(copilot.id),
    },
  ]

  const detailModal = (
    <CopilotDetailModal
      opened={detailOpened}
      onClose={() => setDetailOpened(false)}
      type={type}
      copilot={copilot}
      onUse={handleUse}
    />
  )

  if (isSmallScreen) {
    return (
      <>
        <div className="flex min-w-0 items-center">
          <UnstyledButton
            onClick={() => (type === 'local' ? handleUse(copilot) : setDetailOpened(true))}
            className="flex min-w-0 flex-1 items-start gap-3 py-3 pl-3.5 pr-1 text-left"
          >
            <CopilotAvatar copilot={copilot} size={40} radius={10} />
            <Stack gap={2} className="min-w-0 flex-1">
              <Flex align="center" gap={6} mih={20} miw={0}>
                <Highlight
                  highlight={highlightTerm}
                  highlightStyles={HIGHLIGHT_STYLES}
                  fw={600}
                  fz={14}
                  lh="20px"
                  c="chatbox-primary"
                  lineClamp={1}
                  className="min-w-0"
                >
                  {name}
                </Highlight>
                {type === 'local' && copilot.starred && (
                  <ScalableIcon
                    icon={IconPinned}
                    size={14}
                    strokeWidth={ICON_STROKE_WIDTH}
                    className="flex-none text-chatbox-tint-tertiary"
                  />
                )}
                {tags?.[0] && (
                  <span className={type === 'local' ? 'ml-auto flex-none' : 'flex-none'}>
                    <TagChip tag={tags[0]} />
                  </span>
                )}
              </Flex>
              <Highlight
                highlight={highlightTerm}
                highlightStyles={HIGHLIGHT_STYLES}
                fz={13}
                lh="18px"
                c="chatbox-secondary"
                lineClamp={2}
              >
                {description || prompt}
              </Highlight>
            </Stack>
          </UnstyledButton>
          {type === 'local' ? (
            <ActionMenu position="bottom-end" items={menuItems}>
              <IconButton icon={IconDots} size="lg" iconSize={ICON_SIZE.nav} aria-label={t('More')} />
            </ActionMenu>
          ) : (
            <Button
              variant="subtle"
              color={added ? 'chatbox-secondary' : 'chatbox-primary'}
              h={44}
              px="xs"
              mr={4}
              fw={400}
              fz={13}
              aria-pressed={added}
              leftSection={
                <ScalableIcon
                  icon={added ? IconCheck : IconPlus}
                  size={16}
                  strokeWidth={ICON_STROKE_WIDTH}
                  className={added ? 'text-chatbox-tint-success' : undefined}
                />
              }
              onClick={() => (added ? removeAdded() : addFeaturedCopilot(copilot, store))}
            >
              {added ? t('Added') : t('Add')}
            </Button>
          )}
        </div>
        {detailModal}
      </>
    )
  }

  return (
    <>
      <Stack
        onClick={() => setDetailOpened(true)}
        gap={10}
        p={14}
        mih={128}
        className="group relative min-w-0 cursor-pointer rounded-xl border border-solid border-chatbox-border-primary bg-chatbox-background-primary transition-shadow hover:border-chatbox-border-secondary hover:shadow-md"
      >
        <Flex align="center" gap={10}>
          <CopilotAvatar copilot={copilot} size={40} radius={10} />

          <Highlight
            highlight={highlightTerm}
            highlightStyles={HIGHLIGHT_STYLES}
            fw={600}
            size="sm"
            c="chatbox-primary"
            lineClamp={1}
            className="min-w-0 flex-1"
          >
            {name}
          </Highlight>

          {type === 'local' && copilot.starred && (
            <ScalableIcon icon={IconPinnedFilled} size={14} className="flex-none text-chatbox-tint-tertiary" />
          )}

          {type === 'local' && (
            <Flex onClick={(e) => e.stopPropagation()}>
              <ActionMenu position="bottom-end" items={menuItems}>
                <IconButton
                  icon={IconDots}
                  iconSize={ICON_SIZE.inline}
                  aria-label={t('More')}
                  className={HOVER_REVEAL_CLASS}
                />
              </ActionMenu>
            </Flex>
          )}
        </Flex>

        <Highlight
          highlight={highlightTerm}
          highlightStyles={HIGHLIGHT_STYLES}
          fz={13}
          lh={1.5}
          c="chatbox-secondary"
          lineClamp={2}
          className="min-h-[39px]"
        >
          {description || prompt}
        </Highlight>

        <Flex align="center" gap={6} mt="auto">
          <Flex gap={4} className="min-w-0 flex-1 overflow-hidden">
            {tags?.slice(0, 2).map((tag) => (
              <TagChip key={tag} tag={tag} />
            ))}
          </Flex>

          {type === 'local' ? (
            <Button
              variant="default"
              size="compact-xs"
              radius="md"
              leftSection={<ScalableIcon icon={IconMessageCircle} size={14} />}
              className={HOVER_REVEAL_CLASS}
              onClick={(e) => {
                e.stopPropagation()
                handleUse(copilot)
              }}
            >
              {t('Start chat')}
            </Button>
          ) : added ? (
            <Button
              size="compact-xs"
              radius="md"
              variant="subtle"
              color="chatbox-secondary"
              aria-pressed
              leftSection={<ScalableIcon icon={IconCheck} size={14} className="text-chatbox-tint-success" />}
              onClick={(e) => {
                e.stopPropagation()
                removeAdded()
              }}
            >
              {t('Added')}
            </Button>
          ) : (
            <Button
              size="compact-xs"
              radius="md"
              variant="subtle"
              color="chatbox-secondary"
              leftSection={<ScalableIcon icon={IconPlus} size={14} />}
              onClick={(e) => {
                e.stopPropagation()
                addFeaturedCopilot(copilot, store)
              }}
            >
              {t('Add')}
            </Button>
          )}
        </Flex>
      </Stack>

      {detailModal}
    </>
  )
}

export default CopilotItem
