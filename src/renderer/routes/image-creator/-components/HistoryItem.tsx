import { ActionIcon, Flex, Image, Loader, Skeleton, Text, UnstyledButton } from '@mantine/core'
import { useMediaQuery } from '@mantine/hooks'
import type { ImageGeneration } from '@shared/types'
import { IconAlertCircle, IconDots, IconPhoto, IconPhotoOff, IconTrash } from '@tabler/icons-react'
import clsx from 'clsx'
import { type PointerEvent as ReactPointerEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import ActionMenu from '@/components/ActionMenu'
import { AppTooltip as Tooltip } from '@/components/ui/tooltip'
import { useBlob } from '@/hooks/useBlob'
import { blobToDataUrl, isDirectImageSource } from './constants'

export interface HistoryItemProps {
  record: ImageGeneration
  isActive: boolean
  isMobile?: boolean
  modelDisplayName: string
  onClick: () => void
  onDelete: (id: string) => void
}

/** Wide layouts reveal the menu on hover or focus; devices that cannot hover (tablets, touch laptops) always show it. */
const MORE_REVEAL_CLASS =
  'opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 [@media(hover:none)]:opacity-100'

const LONG_PRESS_MS = 500
const LONG_PRESS_MOVE_TOLERANCE = 10

/**
 * Opens the record menu on a touch long press. Android also fires `contextmenu` on long press, but
 * iOS WebKit does not, so a timer covers touch and pen pointers.
 */
function useLongPress(onLongPress: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const start = useRef<{ x: number; y: number } | null>(null)
  const fired = useRef(false)

  const cancel = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    start.current = null
  }

  return {
    /** True once after a long press, so the click that follows does not also open the record. */
    consumeFired() {
      const value = fired.current
      fired.current = false
      return value
    },
    handlers: {
      onPointerDown: (e: ReactPointerEvent) => {
        if (e.pointerType === 'mouse') return
        fired.current = false
        start.current = { x: e.clientX, y: e.clientY }
        timer.current = setTimeout(() => {
          fired.current = true
          timer.current = null
          onLongPress()
        }, LONG_PRESS_MS)
      },
      onPointerMove: (e: ReactPointerEvent) => {
        if (!start.current) return
        if (
          Math.abs(e.clientX - start.current.x) > LONG_PRESS_MOVE_TOLERANCE ||
          Math.abs(e.clientY - start.current.y) > LONG_PRESS_MOVE_TOLERANCE
        )
          cancel()
      },
      onPointerUp: cancel,
      onPointerCancel: cancel,
      onPointerLeave: cancel,
    },
  }
}

export function HistoryItem({ record, isActive, isMobile, modelDisplayName, onClick, onDelete }: HistoryItemProps) {
  const { t } = useTranslation()
  const [menuOpened, setMenuOpened] = useState(false)
  const longPress = useLongPress(() => setMenuOpened(true))
  // A small window driven by a mouse still shows the prompt on hover, as the drawer hint says.
  const canHover = useMediaQuery('(hover: hover)') ?? false
  const firstImage = record.generatedImages[0]
  const thumbnail = record.generatedImageThumbnails?.[0] || firstImage
  const label = record.prompt || modelDisplayName
  const failedWithoutImage = !firstImage && record.status === 'error'

  const tile = (
    <UnstyledButton
      onClick={(e) => {
        e.stopPropagation()
        if (longPress.consumeFired()) return
        onClick()
      }}
      aria-label={label}
      aria-current={isActive || undefined}
      onContextMenu={(e) => {
        e.preventDefault()
        setMenuOpened(true)
      }}
      onKeyDown={(e) => {
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
          e.preventDefault()
          setMenuOpened(true)
        }
      }}
      {...(isMobile ? longPress.handlers : {})}
      className={clsx(
        'relative block aspect-square w-full select-none overflow-hidden',
        // WebKit would otherwise answer a long press with its own image callout instead of the record menu.
        isMobile ? 'rounded-xl [-webkit-touch-callout:none]' : 'rounded-md border-solid',
        isMobile
          ? isActive && 'outline outline-2 outline-offset-2 outline-[var(--chatbox-tint-brand)]'
          : isActive
            ? 'border-2 border-chatbox-tint-brand'
            : 'border border-chatbox-border-primary',
        // Small screens mark a failed record with a dashed frame and a label, not only a red icon.
        isMobile && failedWithoutImage && 'border border-dashed border-chatbox-border-secondary'
      )}
    >
      {firstImage ? (
        <HistoryThumbnail storageKey={thumbnail} />
      ) : (
        <Flex
          direction="column"
          align="center"
          justify="center"
          gap={4}
          h="100%"
          className={
            failedWithoutImage && isMobile ? 'bg-chatbox-background-primary-hover' : 'bg-chatbox-background-secondary'
          }
        >
          {record.status === 'generating' || record.status === 'pending' ? (
            <Loader size={18} color="chatbox-brand" />
          ) : record.status === 'error' ? (
            <>
              <IconAlertCircle size={isMobile ? 22 : 20} className="text-chatbox-tint-error" />
              {isMobile && (
                <Text fz={12} lh="18px" c="chatbox-secondary">
                  {t('Failed')}
                </Text>
              )}
            </>
          ) : (
            <IconPhoto size={20} className="text-chatbox-tint-tertiary" />
          )}
        </Flex>
      )}
    </UnstyledButton>
  )

  return (
    <ActionMenu
      type="contextual"
      trigger="manual"
      opened={menuOpened}
      onChange={setMenuOpened}
      position="bottom-end"
      withinPortal={!isMobile}
      items={[
        {
          text: t('Delete'),
          icon: IconTrash,
          doubleCheck: { text: t<string>('Delete this chat?') },
          onClick: () => onDelete(record.id),
        },
      ]}
    >
      <div className="group relative min-w-0">
        {isMobile ? (
          canHover ? (
            <Tooltip label={label} multiline maw={240} openDelay={400}>
              {tile}
            </Tooltip>
          ) : (
            tile
          )
        ) : (
          <>
            <Tooltip label={label} multiline maw={240} openDelay={400} position="left">
              {tile}
            </Tooltip>
            <ActionIcon
              aria-label={t('More')}
              aria-haspopup="menu"
              aria-expanded={menuOpened}
              variant="default"
              size="sm"
              className={`absolute right-1 top-1 ${MORE_REVEAL_CLASS}`}
              onClick={(e) => {
                e.stopPropagation()
                setMenuOpened((value) => !value)
              }}
            >
              <IconDots size={14} />
            </ActionIcon>
          </>
        )}
      </div>
    </ActionMenu>
  )
}

interface HistoryThumbnailProps {
  storageKey: string
}

function HistoryThumbnail({ storageKey }: HistoryThumbnailProps) {
  const isDirectSource = isDirectImageSource(storageKey)
  const { data: blob, isError } = useBlob(isDirectSource ? undefined : storageKey)
  const imageUrl = isDirectSource ? storageKey : blob ? blobToDataUrl(blob) : null

  if (isError) {
    return (
      <Flex align="center" justify="center" h="100%" className="bg-[var(--chatbox-background-tertiary)]">
        <IconPhotoOff size={20} className="opacity-30" />
      </Flex>
    )
  }

  if (!imageUrl) {
    return <Skeleton h="100%" w="100%" radius={0} />
  }

  return <Image src={imageUrl} h="100%" w="100%" fit="cover" radius={0} draggable={false} />
}
