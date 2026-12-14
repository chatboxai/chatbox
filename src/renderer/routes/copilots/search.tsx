import { Button, Flex, Stack, Text } from '@mantine/core'
import { createFileRoute } from '@tanstack/react-router'
import { zodValidator } from '@tanstack/zod-adapter'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { useMyCopilots, useRemoteCopilotsByCursor } from '@/hooks/useCopilots'
import { useIsSmallScreen } from '@/hooks/useScreenChange'
import CopilotItem, { CopilotCollection } from './-components/CopilotItem'

const searchSchema = z.object({
  q: z.string().optional(),
})

export const Route = createFileRoute('/copilots/search' as never)({
  component: CopilotSearch,
  validateSearch: zodValidator(searchSchema),
})

const PAGE_SIZE = 18

function CopilotSearch() {
  const { t } = useTranslation()
  const { copilots: myCopilots } = useMyCopilots()
  const searchParams = Route.useSearch() as { q?: string }

  const isSmallScreen = useIsSmallScreen()
  const term = (searchParams.q ?? '').trim()
  const normalizedTerm = term.toLowerCase()

  const filteredMyCopilots = useMemo(() => {
    return myCopilots.filter(
      (copilot) =>
        copilot.name.toLowerCase().includes(normalizedTerm) ||
        copilot.prompt.toLowerCase().includes(normalizedTerm) ||
        copilot.description?.toLowerCase().includes(normalizedTerm)
    )
  }, [myCopilots, normalizedTerm])

  const {
    copilots: remoteCopilots,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    isLoading,
  } = useRemoteCopilotsByCursor({
    search: normalizedTerm || undefined,
    limit: PAGE_SIZE,
  })

  return (
    <Stack p="md" gap={isSmallScreen ? 'sm' : 'lg'} className="max-w-7xl">
      {filteredMyCopilots.length > 0 && (
        <Stack gap="sm">
          <GroupTitle>{`${t('Mine')} · ${filteredMyCopilots.length}`}</GroupTitle>
          <CopilotCollection>
            {filteredMyCopilots.map((copilot) => (
              <CopilotItem key={copilot.id} copilot={copilot} type="local" highlightTerm={term} />
            ))}
          </CopilotCollection>
        </Stack>
      )}

      <Stack gap="sm">
        <GroupTitle>
          {isLoading
            ? t('Chatbox Featured')
            : `${t('Chatbox Featured')} · ${remoteCopilots.length}${hasNextPage ? '+' : ''}`}
        </GroupTitle>

        {isLoading && (
          <div className="py-12 text-center">
            <Text c="chatbox-tertiary" size="sm">
              {t('Loading...')}
            </Text>
          </div>
        )}

        {!isLoading && normalizedTerm && remoteCopilots.length === 0 && (
          <div className="py-12 text-center">
            <Text c="chatbox-tertiary" size="sm">
              {t('No copilots matched your search.')}
            </Text>
          </div>
        )}

        {!isLoading && remoteCopilots.length > 0 && (
          <CopilotCollection>
            {remoteCopilots.map((copilot) => (
              <CopilotItem key={copilot.id} copilot={copilot} type="remote" highlightTerm={term} />
            ))}
          </CopilotCollection>
        )}

        {hasNextPage && (
          <Flex justify="center">
            <Button variant="default" size="sm" onClick={() => fetchNextPage()} loading={isFetchingNextPage}>
              {t('Load More')}
            </Button>
          </Flex>
        )}
      </Stack>
    </Stack>
  )
}

export default CopilotSearch

/** Group heading with its result count; small screens use the compact tertiary style of list groups. */
function GroupTitle({ children }: { children: string }) {
  const isSmallScreen = useIsSmallScreen()
  return (
    <Text
      component="h2"
      m={0}
      fz={isSmallScreen ? 12 : 14}
      fw={600}
      lh={isSmallScreen ? '18px' : '20px'}
      c={isSmallScreen ? 'chatbox-tertiary' : undefined}
    >
      {children}
    </Text>
  )
}
