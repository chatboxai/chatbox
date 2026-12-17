import { Button, CloseButton, Flex, Stack, Text, UnstyledButton } from '@mantine/core'
import type { CopilotDetail, ImageSource } from '@shared/types'
import {
  IconCheck,
  IconChevronDown,
  IconChevronUp,
  IconCopy,
  IconEdit,
  IconMessageCircle,
  IconPlus,
} from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Gallery, Item as GalleryItem } from 'react-photoswipe-gallery'
import { AdaptiveModal } from '@/components/common/AdaptiveModal'
import { ScalableIcon } from '@/components/common/ScalableIcon'
import { ImageInStorage } from '@/components/Image'
import { useFetchBlob } from '@/hooks/useBlob'
import { useCopied } from '@/hooks/useCopied'
import { useMyCopilots } from '@/hooks/useCopilots'
import { useIsSmallScreen } from '@/hooks/useScreenChange'
import CopilotAvatar from './CopilotAvatar'
import { addFeaturedCopilot, confirmRemoveFeaturedCopilot, openCopilotEditor } from './copilotActions'

function loadImageSize(src: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new window.Image()
    img.onload = () => resolve({ width: img.width, height: img.height })
    img.onerror = reject
    img.src = src
  })
}

function CopilotScreenshotGalleryItem({
  source,
  alt,
  className,
}: {
  source: ImageSource
  alt?: string
  className?: string
}) {
  if (source.type === 'storage-key') {
    return <StorageKeyGalleryItem storageKey={source.storageKey} className={className} />
  }
  return <UrlGalleryItem url={source.url} alt={alt} className={className} />
}

function UrlGalleryItem({ url, alt, className }: { url: string; alt?: string; className?: string }) {
  const { data: size } = useQuery({
    queryKey: ['copilot-screenshot-url-size', url],
    queryFn: () => loadImageSize(url),
    staleTime: Infinity,
    gcTime: 60 * 1000,
  })

  return (
    <GalleryItem original={url} thumbnail={url} width={size?.width ?? 1024} height={size?.height ?? 1024}>
      {({ ref, open }) => (
        <img ref={ref} src={url} alt={alt} className={`cursor-pointer ${className || ''}`} onClick={open} />
      )}
    </GalleryItem>
  )
}

function StorageKeyGalleryItem({ storageKey, className }: { storageKey: string; className?: string }) {
  const fetchBlob = useFetchBlob()
  const { data: pic } = useQuery({
    queryKey: ['copilot-screenshot-gallery', storageKey],
    queryFn: async () => {
      const blob = await fetchBlob(storageKey)
      if (!blob) return null
      const base64 = blob.startsWith('data:image/') ? blob : `data:image/png;base64,${blob}`
      const size = await loadImageSize(base64)
      return { data: base64, ...size }
    },
    staleTime: Infinity,
    gcTime: 60 * 1000,
  })

  if (!pic) return <ImageInStorage storageKey={storageKey} className={className} />

  return (
    <GalleryItem original={pic.data} thumbnail={pic.data} width={pic.width} height={pic.height}>
      {({ ref, open }) => (
        <img ref={ref} src={pic.data} className={`cursor-pointer ${className || ''}`} onClick={open} />
      )}
    </GalleryItem>
  )
}

/** About six lines of prompt text before the box collapses behind a fade. */
const PROMPT_COLLAPSED_HEIGHT = 124

function PromptPreview({ prompt }: { prompt: string }) {
  const { t } = useTranslation()
  const { copied, copy } = useCopied(prompt)
  const [expanded, setExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!prompt) {
      setOverflowing(false)
      return
    }
    const box = boxRef.current
    if (box) setOverflowing(box.scrollHeight > PROMPT_COLLAPSED_HEIGHT + 1)
  }, [prompt])

  const collapsed = overflowing && !expanded

  return (
    <Stack gap={8}>
      <Flex align="center">
        <Text fz={12} fw={600} c="chatbox-tertiary" className="flex-1">
          {t('Prompt')}
        </Text>
        <UnstyledButton onClick={copy} className="flex items-center gap-1 text-chatbox-tint-secondary">
          <ScalableIcon icon={copied ? IconCheck : IconCopy} size={14} />
          <Text span fz={12} c="inherit">
            {copied ? t('Copied') : t('Copy')}
          </Text>
        </UnstyledButton>
      </Flex>
      <div
        ref={boxRef}
        className={`relative rounded-[10px] bg-chatbox-background-secondary px-3.5 py-3 ${
          collapsed ? 'overflow-hidden' : 'max-h-[40vh] overflow-y-auto'
        }`}
        style={collapsed ? { maxHeight: PROMPT_COLLAPSED_HEIGHT } : undefined}
      >
        <Text fz={13} lh={1.6} c="chatbox-primary" className="whitespace-pre-wrap break-words">
          {prompt}
        </Text>
        {collapsed && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-b from-transparent to-[var(--chatbox-background-secondary)]" />
        )}
      </div>
      {overflowing && (
        <UnstyledButton
          onClick={() => setExpanded((value) => !value)}
          className="flex items-center gap-0.5 self-start text-chatbox-tint-brand"
        >
          <Text span fz={12} c="inherit">
            {expanded ? t('Collapse') : t('Show all')}
          </Text>
          <ScalableIcon icon={expanded ? IconChevronUp : IconChevronDown} size={13} />
        </UnstyledButton>
      )}
    </Stack>
  )
}

interface CopilotDetailModalProps {
  opened: boolean
  onClose: () => void
  type: 'local' | 'remote'
  copilot: CopilotDetail | null
  onUse?: (copilot: CopilotDetail) => void
}

export function CopilotDetailModal({ opened, onClose, type, copilot, onUse }: CopilotDetailModalProps) {
  const { t } = useTranslation()
  const store = useMyCopilots()
  const galleryOpenRef = useRef(false)
  const isSmallScreen = useIsSmallScreen()
  // The drawer already pads its content on small screens.
  const px = isSmallScreen ? 4 : 20

  const handleClose = useCallback(() => {
    if (galleryOpenRef.current) return
    onClose()
  }, [onClose])

  if (!copilot) return null

  const { name, description, prompt, tags, screenshots } = copilot
  const added = type === 'remote' && store.copilots.some((item) => item.id === copilot.id)
  const tagLabels = tags?.map((tag) => t(tag)) ?? []
  const subtitle = (type === 'remote' ? [t('Chatbox Featured'), ...tagLabels] : tagLabels).join(' · ')

  // Small screens stack full-width actions at touch height.
  const actionHeight = isSmallScreen ? 44 : undefined
  const editButton = (
    <Button
      variant="default"
      fullWidth={isSmallScreen}
      h={actionHeight}
      leftSection={<ScalableIcon icon={IconEdit} size={16} />}
      onClick={() => {
        onClose()
        openCopilotEditor(copilot, store)
      }}
    >
      {t('Edit')}
    </Button>
  )
  const addedButton = added ? (
    <Button
      variant={isSmallScreen ? 'default' : 'light'}
      color={isSmallScreen ? undefined : 'chatbox-gray'}
      fullWidth={isSmallScreen}
      h={actionHeight}
      aria-pressed
      leftSection={<ScalableIcon icon={IconCheck} size={16} className="text-chatbox-tint-success" />}
      onClick={async () => {
        if (await confirmRemoveFeaturedCopilot(copilot, store)) onClose()
      }}
    >
      {t('Added to My Copilots')}
    </Button>
  ) : (
    <Button
      variant="default"
      fullWidth={isSmallScreen}
      h={actionHeight}
      aria-pressed={false}
      leftSection={<ScalableIcon icon={IconPlus} size={16} />}
      onClick={() => addFeaturedCopilot(copilot, store)}
    >
      {t('Add to My Copilots')}
    </Button>
  )
  const startChatButton = (
    <Button
      variant="default"
      fullWidth={isSmallScreen}
      h={actionHeight}
      leftSection={<ScalableIcon icon={IconMessageCircle} size={16} />}
      onClick={() => {
        onUse?.(copilot)
        onClose()
      }}
    >
      {t('Start chat')}
    </Button>
  )

  return (
    <AdaptiveModal
      opened={opened}
      onClose={handleClose}
      centered
      size={560}
      radius={14}
      trapFocus={false}
      withCloseButton={false}
      padding={0}
    >
      <Stack gap={0}>
        <Flex gap={14} align="flex-start" px={px} pt={isSmallScreen ? 0 : 20}>
          <CopilotAvatar copilot={copilot} size={48} radius={12} />
          <Stack gap={4} className="min-w-0 flex-1">
            <Text fz={18} fw={600} lh={1.3} lineClamp={2}>
              {name}
            </Text>
            {subtitle && (
              <Text fz={12} c="chatbox-tertiary">
                {subtitle}
              </Text>
            )}
          </Stack>
          <CloseButton onClick={onClose} className="max-md:hidden" />
        </Flex>

        {description && (
          <Text fz={14} lh={1.6} c="chatbox-primary" px={px} pt={14} className="whitespace-pre-wrap">
            {description}
          </Text>
        )}

        {prompt && (
          <div className="pt-[18px]" style={{ paddingInline: px }}>
            <PromptPreview prompt={prompt} />
          </div>
        )}

        {screenshots && screenshots.length > 0 && (
          <Stack gap={8} px={px} pt={18}>
            <Text fz={12} fw={600} c="chatbox-tertiary">
              {t('Screenshots')}
            </Text>
            <Gallery
              onOpen={(pswp) => {
                galleryOpenRef.current = true
                pswp.on('close', () => {
                  setTimeout(() => {
                    galleryOpenRef.current = false
                  }, 100)
                })
              }}
            >
              <Flex gap="xs" wrap="wrap" className="overflow-x-auto pb-xs">
                {screenshots.map((screenshot) => {
                  const key = screenshot.type === 'storage-key' ? screenshot.storageKey : screenshot.url
                  return (
                    <CopilotScreenshotGalleryItem
                      key={key}
                      source={screenshot}
                      alt={name}
                      className="h-[120px] w-[120px] rounded-lg border border-solid border-chatbox-border-primary object-cover"
                    />
                  )
                })}
              </Flex>
            </Gallery>
          </Stack>
        )}

        {isSmallScreen ? (
          // Small screens stack full-width actions, as AdaptiveModal.Actions does.
          <Stack gap={8} px={px} pt={20}>
            {startChatButton}
            {type === 'local' && editButton}
            {type === 'remote' && addedButton}
            {added && (
              <Text fz={12} c="chatbox-tertiary" ta="center">
                {t('Click again to remove it from My Copilots')}
              </Text>
            )}
          </Stack>
        ) : (
          // One row: the hint takes the space between the buttons and wraps, so Start chat stays on the right.
          <Flex align="center" gap={10} p={20} wrap="nowrap">
            <div className="flex-none">
              {type === 'local' && editButton}
              {type === 'remote' && addedButton}
            </div>
            <div className="min-w-0 flex-1">
              {added && (
                <Text fz={12} lh="16px" c="chatbox-tertiary">
                  {t('Click again to remove it from My Copilots')}
                </Text>
              )}
            </div>
            <div className="flex-none">{startChatButton}</div>
          </Flex>
        )}
      </Stack>
    </AdaptiveModal>
  )
}

export default CopilotDetailModal
