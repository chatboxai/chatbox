import { Button, Flex, Image, Menu, Paper, Skeleton, Stack, Text } from '@mantine/core'
import { IconDots, IconDownload, IconMaximize, IconMessageReport, IconPhoto, IconPhotoOff } from '@tabler/icons-react'
import { useQuery } from '@tanstack/react-query'
import type PhotoSwipe from 'photoswipe'
import type { UIElementData } from 'photoswipe'
import { memo, useCallback, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Gallery, Item as GalleryItem } from 'react-photoswipe-gallery'
import { ICON_SIZE, ICON_STROKE_WIDTH, IconButton } from '@/components/common/IconButton'
import { ScalableIcon } from '@/components/common/ScalableIcon'
import { useFetchBlob } from '@/hooks/useBlob'
import { useIsSmallScreen } from '@/hooks/useScreenChange'
import platform from '@/platform'

import { blobToDataUrl, getImageSizeFromUrl, isDirectImageSource, isHttpImageSource } from './constants'

export interface GeneratedImagesGalleryProps {
  images: string[] // CDN URLs or local storage keys
  thumbnails?: string[]
  onUseAsReference: (urlOrKey: string) => void
  onReport?: () => void
}

export const GeneratedImagesGallery = memo(function GeneratedImagesGallery({
  images,
  thumbnails,
  onUseAsReference,
  onReport,
}: GeneratedImagesGalleryProps) {
  const imageKeys = images
  const imageKeysRef = useRef(imageKeys)
  imageKeysRef.current = imageKeys
  const isSmallScreen = useIsSmallScreen()
  const fetchBlob = useFetchBlob()

  const uiElements: UIElementData[] = [
    {
      name: 'custom-download-button',
      ariaLabel: 'Download',
      order: 9,
      isButton: true,
      html: {
        isCustomSVG: true,
        inner:
          '<path d="M20.5 14.3 17.1 18V10h-2.2v7.9l-3.4-3.6L10 16l6 6.1 6-6.1ZM23 23H9v2h14Z" id="pswp__icn-download"/>',
        outlineID: 'pswp__icn-download',
      },
      appendTo: 'bar',
      onClick: async (_e: MouseEvent, _el: HTMLElement, pswp: PhotoSwipe) => {
        const keyOrUrl = imageKeysRef.current[pswp.currIndex]
        if (!keyOrUrl) return

        // If it's a URL, download it directly
        if (isHttpImageSource(keyOrUrl)) {
          const filename = `image_${Date.now()}.png`
          platform.exporter.exportByUrl(filename, keyOrUrl)
          return
        }

        // Otherwise read from storage
        const base64 = await fetchBlob(keyOrUrl)
        if (!base64) return
        const filename =
          platform.type === 'mobile'
            ? `${keyOrUrl.replaceAll(':', '_')}_${Math.random().toString(36).substring(7)}`
            : keyOrUrl
        platform.exporter.exportImageFile(filename, base64)
      },
    },
  ]

  return (
    <Gallery uiElements={uiElements}>
      <Flex gap="md" wrap="wrap" justify="center" className="w-full">
        {imageKeys.map((keyOrUrl, index) => (
          <GeneratedImageGalleryItem
            key={keyOrUrl}
            keyOrUrl={keyOrUrl}
            thumbnailUrl={thumbnails?.[index]}
            onUseAsReference={() => onUseAsReference(keyOrUrl)}
            onReport={onReport}
            isSmallScreen={isSmallScreen}
          />
        ))}
      </Flex>
    </Gallery>
  )
})

interface GeneratedImageGalleryItemProps {
  keyOrUrl: string
  thumbnailUrl?: string
  onUseAsReference: () => void
  onReport?: () => void
  isSmallScreen: boolean
}

// Calculate display dimensions based on image aspect ratio
// Fixed height for standard ratios, adjusted for extreme ratios
const MAX_HEIGHT = 480
const MAX_WIDTH = 840
const MIN_WIDTH = 320
const MOBILE_SIZE = 320 // Placeholder height on small screens until the image size is known

function calculateDisplaySize(width: number, height: number): { displayWidth: number; displayHeight: number } {
  const aspectRatio = width / height

  // Start with max height and calculate width
  let displayHeight = MAX_HEIGHT
  let displayWidth = displayHeight * aspectRatio

  // If width exceeds max, scale down
  if (displayWidth > MAX_WIDTH) {
    displayWidth = MAX_WIDTH
    displayHeight = displayWidth / aspectRatio
  }

  // If width is too small, scale up (for very tall images)
  if (displayWidth < MIN_WIDTH) {
    displayWidth = MIN_WIDTH
    displayHeight = displayWidth / aspectRatio
  }

  return { displayWidth: Math.round(displayWidth), displayHeight: Math.round(displayHeight) }
}

function GeneratedImageGalleryItem({
  keyOrUrl,
  thumbnailUrl,
  onUseAsReference,
  onReport,
  isSmallScreen,
}: GeneratedImageGalleryItemProps) {
  const { t } = useTranslation()
  const [failedSources, setFailedSources] = useState<string[]>([])
  const isDirectSource = isDirectImageSource(keyOrUrl)
  const fetchBlob = useFetchBlob()

  const {
    data: originalData,
    isError,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ['generated-image-gallery', keyOrUrl],
    queryFn: async ({ signal }) => {
      if (isDirectSource) {
        // For URLs, we need to load the image to get dimensions
        const size = await getImageSizeFromUrl(keyOrUrl, signal)
        const displaySize = calculateDisplaySize(size.width, size.height)
        return {
          data: keyOrUrl,
          ...size,
          ...displaySize,
          isDirectSource: true,
          isHttpSource: isHttpImageSource(keyOrUrl),
        }
      }
      // For storage keys, read from local storage
      const blob = await fetchBlob(keyOrUrl)
      if (!blob) throw new Error('Generated image is missing from storage')
      const base64 = blobToDataUrl(blob)
      const size = await getImageSizeFromUrl(base64, signal)
      const displaySize = calculateDisplaySize(size.width, size.height)
      return { data: base64, ...size, ...displaySize, isDirectSource: false, isHttpSource: false }
    },
    retry: false,
    networkMode: 'always',
    staleTime: Infinity,
    gcTime: 60 * 1000,
  })

  const thumbnail = useQuery({
    queryKey: ['generated-image-thumbnail', thumbnailUrl],
    enabled: !!thumbnailUrl && thumbnailUrl !== keyOrUrl && isHttpImageSource(thumbnailUrl),
    queryFn: async ({ signal }) => {
      if (!thumbnailUrl) throw new Error('Thumbnail URL is missing')
      const size = await getImageSizeFromUrl(thumbnailUrl, signal)
      return { data: thumbnailUrl, ...size, ...calculateDisplaySize(size.width, size.height) }
    },
    retry: false,
    networkMode: 'always',
    staleTime: Infinity,
    gcTime: 60 * 1000,
  })
  const imageData =
    originalData && !failedSources.includes(originalData.data)
      ? originalData
      : thumbnail.data && !failedSources.includes(thumbnail.data.data)
        ? thumbnail.data
        : undefined
  const loadFailed = isError || (!!originalData && failedSources.includes(originalData.data))
  const originalReady = !!originalData && !loadFailed
  const reload = () => {
    void refetch().then((result) => {
      if (!result.isError) setFailedSources((sources) => sources.filter((source) => source !== result.data?.data))
    })
    if (thumbnail.isError || (thumbnail.data && failedSources.includes(thumbnail.data.data))) {
      void thumbnail.refetch().then((result) => {
        if (!result.isError) setFailedSources((sources) => sources.filter((source) => source !== result.data?.data))
      })
    }
  }
  const loadingNotice = (
    <Flex direction="column" align="center" gap="xs" p="md" role={loadFailed ? 'alert' : 'status'}>
      <Text size="sm" ta="center">
        {loadFailed ? t('Image generated, but failed to load') : t('Loading full-size image...')}
      </Text>
      {loadFailed && (
        <Button variant="light" size="xs" loading={isFetching} onClick={reload}>
          {t('Reload image')}
        </Button>
      )}
    </Flex>
  )

  // Small screens: the full content width at the image's own aspect ratio (a square placeholder while loading).
  // Wide layouts: a size bounded by MAX_HEIGHT / MAX_WIDTH at the image's aspect ratio.
  const displayWidth: number | string = isSmallScreen ? '100%' : (imageData?.displayWidth ?? 320)
  const displayHeight = isSmallScreen ? MOBILE_SIZE : (imageData?.displayHeight ?? MAX_HEIGHT)

  const handleDownload = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      if (!originalData && !isHttpImageSource(keyOrUrl)) return
      const filename = `image_${Date.now()}`
      if (isHttpImageSource(keyOrUrl)) {
        void platform.exporter.exportByUrl(`${filename}.png`, keyOrUrl)
      } else if (originalData) {
        void platform.exporter.exportImageFile(filename, originalData.data)
      }
    },
    [keyOrUrl, originalData]
  )

  const handleUseRef = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      onUseAsReference()
    },
    [onUseAsReference]
  )

  const handleReport = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation()
      onReport?.()
    },
    [onReport]
  )

  if (loadFailed && !imageData) {
    return (
      <Paper
        radius="lg"
        h={displayHeight}
        w={displayWidth}
        maw="100%"
        className="bg-[var(--chatbox-background-tertiary)] flex flex-col items-center justify-center"
      >
        <IconPhotoOff size={32} className="text-[var(--chatbox-tint-tertiary)]" />
        {loadingNotice}
      </Paper>
    )
  }

  // Loading state
  if (!imageData) {
    return (
      <Skeleton
        h={displayHeight}
        w={displayWidth}
        radius="lg"
        className="bg-[var(--chatbox-background-tertiary)]"
        animate
      />
    )
  }

  return (
    <GalleryItem
      original={originalData?.data ?? keyOrUrl}
      thumbnail={imageData.data}
      width={imageData.width}
      height={imageData.height}
    >
      {({ ref, open }: { ref: React.RefCallback<HTMLImageElement>; open: (e: React.MouseEvent) => void }) => (
        <Stack gap={4} maw="100%" w={displayWidth}>
          <Image
            src={imageData.data}
            alt={t('Generated image')}
            onError={() => setFailedSources((sources) => [...sources, imageData.data])}
            onClick={originalReady ? open : undefined}
            h={isSmallScreen ? 'auto' : displayHeight}
            w={displayWidth}
            maw="100%"
            fit="contain"
            style={isSmallScreen ? { aspectRatio: `${imageData.width} / ${imageData.height}` } : undefined}
            radius="lg"
            ref={ref}
            className={`border border-solid border-chatbox-border-primary bg-chatbox-background-secondary ${originalReady ? 'cursor-zoom-in' : ''}`}
          />
          <Flex gap={2} align="center" justify="center" wrap="wrap">
            <ImageAction icon={IconPhoto} label={t('Use as Reference')} onClick={handleUseRef} />
            <ImageAction icon={IconDownload} label={t('Download')} onClick={handleDownload} />
            <ImageAction
              icon={IconMaximize}
              label={t('View')}
              disabled={!originalReady}
              onClick={originalReady ? open : undefined}
            />
            {onReport && (
              <Menu withinPortal position="bottom-start">
                <Menu.Target>
                  <IconButton icon={IconDots} iconSize={ICON_SIZE.inline} aria-label={t('More')} />
                </Menu.Target>
                <Menu.Dropdown>
                  <Menu.Item leftSection={<IconMessageReport size={16} />} onClick={handleReport}>
                    {t('report')}
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
            )}
          </Flex>
          {!originalReady && loadingNotice}
        </Stack>
      )}
    </GalleryItem>
  )
}

/** A labelled action under the image. */
function ImageAction({
  icon,
  label,
  disabled,
  onClick,
}: {
  icon: typeof IconPhoto
  label: string
  disabled?: boolean
  onClick?: (e: React.MouseEvent) => void
}) {
  return (
    <Button
      variant="subtle"
      color="chatbox-secondary"
      size="compact-sm"
      fw={400}
      fz={13}
      leftSection={<ScalableIcon icon={icon} size={16} strokeWidth={ICON_STROKE_WIDTH} />}
      disabled={disabled}
      onClick={onClick}
    >
      {label}
    </Button>
  )
}
