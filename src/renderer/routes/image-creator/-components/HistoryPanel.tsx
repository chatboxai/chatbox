import { Box, Button, Flex, Skeleton, Stack, Text } from '@mantine/core'
import type { ImageGeneration } from '@shared/types'
import { IconClock } from '@tabler/icons-react'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Virtuoso } from 'react-virtuoso'
import { HistoryItem } from './HistoryItem'
import { formatHistoryDay } from './historyDay'

interface HistoryListFooterContext {
  hasNextPage: boolean
  isFetchingNextPage: boolean
  loadMoreText: string
  onLoadMore: () => void
  /** How to reach the record menu with a mouse, under the last thumbnails; hidden on devices that cannot hover. */
  hint?: string
  /** How to reach it by touch, shown instead of `hint` on devices that cannot hover. */
  touchHint?: string
  /** The small-screen drawer centers its hint. */
  centerHint?: boolean
}

function HistoryListFooter({ context }: { context: HistoryListFooterContext }) {
  if (!context.hasNextPage && !context.hint && !context.touchHint) return null

  return (
    <div className="px-3 pb-3 pt-2">
      {context.hasNextPage && (
        <Button
          variant="subtle"
          size="xs"
          color="gray"
          onClick={context.onLoadMore}
          loading={context.isFetchingNextPage}
          fullWidth
        >
          {context.loadMoreText}
        </Button>
      )}
      {context.hint && (
        <Text
          fz={12}
          lh="18px"
          c="chatbox-tertiary"
          pt={4}
          ta={context.centerHint ? 'center' : undefined}
          className="[@media(hover:none)]:hidden"
        >
          {context.hint}
        </Text>
      )}
      {context.touchHint && (
        <Text
          fz={12}
          lh="18px"
          c="chatbox-tertiary"
          pt={4}
          ta={context.centerHint ? 'center' : undefined}
          className="[@media(hover:hover)]:hidden"
        >
          {context.touchHint}
        </Text>
      )}
    </div>
  )
}

/* ============================================
   History List Content (shared between desktop/mobile)
   ============================================ */

export interface HistoryListContentProps {
  historyCache: ImageGeneration[]
  historyLoading: boolean
  currentRecordId: string | null
  getModelDisplayName: (record: ImageGeneration) => string
  hasNextPage: boolean
  isFetchingNextPage: boolean
  isMobile?: boolean
  onItemClick: (record: ImageGeneration) => void
  onLoadMore: () => void
  onDelete: (id: string) => void
}

export function HistoryListContent({
  historyCache,
  historyLoading,
  currentRecordId,
  getModelDisplayName,
  hasNextPage,
  isFetchingNextPage,
  isMobile,
  onItemClick,
  onLoadMore,
  onDelete,
}: HistoryListContentProps) {
  const { t, i18n } = useTranslation()

  // The small-screen drawer shows three thumbnails per row, the wide panel two.
  const columns = isMobile ? 3 : 2
  const rows = useMemo(() => {
    const result: { date: string; records: ImageGeneration[]; heading: boolean }[] = []
    for (const record of historyCache) {
      const date = formatHistoryDay(record.createdAt, i18n.language)
      const last = result.at(-1)
      if (last?.date === date && last.records.length < columns) last.records.push(record)
      else result.push({ date, records: [record], heading: last?.date !== date })
    }
    return result
  }, [historyCache, i18n.language, columns])
  return (
    <Box className="h-full">
      {historyLoading && historyCache.length === 0 && (
        <Stack gap="sm" p={0}>
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="w-full aspect-square" radius="lg" />
          ))}
        </Stack>
      )}

      {historyCache.length === 0 && !historyLoading && (
        <Flex direction="column" align="center" py="xl" gap="sm" opacity={0.5}>
          <IconClock size={24} />
          <Text size="xs" ta="center">
            {t('No history yet')}
          </Text>
        </Flex>
      )}

      {historyCache.length > 0 && (
        <Virtuoso<(typeof rows)[number], HistoryListFooterContext>
          style={{ height: '100%' }}
          data={rows}
          context={{
            hasNextPage,
            isFetchingNextPage,
            loadMoreText: t('Load More'),
            onLoadMore,
            hint: t('Hover a thumbnail to see its prompt. Right-click to delete it.') ?? undefined,
            touchHint: isMobile ? (t('Long press a thumbnail to delete it') ?? undefined) : undefined,
            centerHint: isMobile,
          }}
          itemContent={(_index, row) => (
            <div className={isMobile ? 'px-4 py-1' : 'px-3 py-1'}>
              {row.heading && (
                <Text fz={12} fw={600} lh="18px" c="chatbox-tertiary" pt="xs" pb={6}>
                  {row.date}
                </Text>
              )}
              <div className={isMobile ? 'grid grid-cols-3 gap-2' : 'grid grid-cols-2 gap-2'}>
                {row.records.map((record) => (
                  <HistoryItem
                    key={record.id}
                    record={record}
                    isActive={currentRecordId === record.id}
                    isMobile={isMobile}
                    modelDisplayName={getModelDisplayName(record)}
                    onClick={() => onItemClick(record)}
                    onDelete={onDelete}
                  />
                ))}
              </div>
            </div>
          )}
          endReached={() => {
            if (hasNextPage && !isFetchingNextPage) {
              onLoadMore()
            }
          }}
          components={{
            Footer: HistoryListFooter,
          }}
        />
      )}
    </Box>
  )
}

/* ============================================
   Desktop History Panel
   ============================================ */

export interface HistoryPanelProps {
  show: boolean
  width: number
  historyCache: ImageGeneration[]
  historyLoading: boolean
  currentRecordId: string | null
  getModelDisplayName: (record: ImageGeneration) => string
  hasNextPage: boolean
  isFetchingNextPage: boolean
  onItemClick: (record: ImageGeneration) => void
  onLoadMore: () => void
  onDelete: (id: string) => void
}

export function HistoryPanel({
  show,
  width,
  historyCache,
  historyLoading,
  currentRecordId,
  getModelDisplayName,
  hasNextPage,
  isFetchingNextPage,
  onItemClick,
  onLoadMore,
  onDelete,
}: HistoryPanelProps) {
  return (
    <Box
      w={show ? width : 0}
      h="100%"
      className="border-0 border-l border-solid border-[var(--chatbox-border-primary)] bg-[var(--chatbox-background-primary)] transition-all duration-300 ease-in-out overflow-hidden shrink-0"
    >
      <Flex direction="column" h="100%" w={width}>
        <Box flex={1} pt="xs" miw={0} mih={0}>
          <HistoryListContent
            historyCache={historyCache}
            historyLoading={historyLoading}
            currentRecordId={currentRecordId}
            getModelDisplayName={getModelDisplayName}
            hasNextPage={hasNextPage}
            isFetchingNextPage={isFetchingNextPage}
            onItemClick={onItemClick}
            onLoadMore={onLoadMore}
            onDelete={onDelete}
          />
        </Box>
      </Flex>
    </Box>
  )
}
