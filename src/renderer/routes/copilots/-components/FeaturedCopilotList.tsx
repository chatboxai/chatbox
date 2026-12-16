import { Button, Flex, Stack, Text } from '@mantine/core'
import { type PropsWithChildren, useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useRemoteCopilotsByCursor, useRemoteCopilotTags } from '@/hooks/useCopilots'
import { useIsSmallScreen } from '@/hooks/useScreenChange'
import CopilotItem, { CopilotCollection } from './CopilotItem'

const PAGE_SIZE = 18

export function FeaturedCopilotList() {
  const { t } = useTranslation()
  const isSmallScreen = useIsSmallScreen()
  const { tags } = useRemoteCopilotTags()
  const [selectedTag, setSelectedTag] = useState<string | undefined>()
  const { copilots, fetchNextPage, hasNextPage, isFetchingNextPage, isLoading } = useRemoteCopilotsByCursor({
    limit: PAGE_SIZE,
    tag: selectedTag,
  })

  const handleTagChange = useCallback((tag: string | undefined) => {
    setSelectedTag((prev) => (prev === tag ? undefined : tag))
  }, [])

  return (
    <Stack gap={14}>
      {/* Small screens keep categories on one line that scrolls sideways, with a fade at the edge. */}
      <div className={isSmallScreen ? 'relative -mx-md' : undefined}>
        <Flex
          gap={isSmallScreen ? 8 : 6}
          wrap={isSmallScreen ? 'nowrap' : 'wrap'}
          className={
            isSmallScreen ? 'overflow-x-auto px-md [scrollbar-width:none] [&::-webkit-scrollbar]:hidden' : undefined
          }
        >
          <TagChip
            large={isSmallScreen}
            selected={selectedTag === undefined}
            onClick={() => handleTagChange(undefined)}
          >
            {t('All')}
          </TagChip>
          {tags.map((tag) => (
            <TagChip
              key={tag}
              large={isSmallScreen}
              selected={selectedTag === tag}
              onClick={() => handleTagChange(tag)}
            >
              {t(tag)}
            </TagChip>
          ))}
        </Flex>
        {isSmallScreen && (
          <div className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-r from-transparent to-[var(--chatbox-background-primary)]" />
        )}
      </div>

      {isLoading && (
        <div className="py-12 text-center">
          <Text c="dimmed" size="sm">
            {t('Loading...')}
          </Text>
        </div>
      )}

      {!isLoading && copilots.length === 0 && (
        <div className="py-12 text-center">
          <Text c="dimmed" size="sm">
            {t('No featured copilots available.')}
          </Text>
        </div>
      )}

      {copilots.length > 0 && (
        <CopilotCollection>
          {copilots.map((copilot) => (
            <CopilotItem key={copilot.id} type="remote" copilot={copilot} />
          ))}
        </CopilotCollection>
      )}

      {hasNextPage && (
        <Flex justify="center">
          <Button
            variant="default"
            radius="md"
            size="compact-md"
            fz={13}
            onClick={() => fetchNextPage()}
            loading={isFetchingNextPage}
          >
            {t('Load More')}
          </Button>
        </Flex>
      )}
    </Stack>
  )
}

function TagChip({
  selected,
  large,
  onClick,
  children,
}: PropsWithChildren & {
  selected: boolean
  /** 32px touch height on small screens. */
  large?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={`${large ? 'h-8 px-3.5' : 'h-7 px-3'} flex-none cursor-pointer select-none whitespace-nowrap rounded-full border-0 text-[13px] transition-colors ${
        selected
          ? 'bg-chatbox-tint-primary font-semibold text-chatbox-background-primary'
          : 'bg-chatbox-background-gray-secondary text-chatbox-tint-secondary hover:bg-chatbox-background-gray-secondary-hover'
      }`}
    >
      {children}
    </button>
  )
}

export default FeaturedCopilotList
