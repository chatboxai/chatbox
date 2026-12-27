import { Button, Flex, Text } from '@mantine/core'
import { IconChevronLeft, IconChevronRight, IconPlus, IconSearch } from '@tabler/icons-react'
import { createFileRoute, Outlet, useCanGoBack, useNavigate, useRouter, useRouterState } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { ICON_SIZE, ICON_STROKE_WIDTH, IconButton } from '@/components/common/IconButton'
import { ScalableIcon } from '@/components/common/ScalableIcon'
import Page from '@/components/layout/Page'
import { useMyCopilots } from '@/hooks/useCopilots'
import { useIsSmallScreen } from '@/hooks/useScreenChange'
import CopilotSearchField, { CopilotSearchModeContext } from './-components/CopilotSearchField'
import { openCopilotEditor } from './-components/copilotActions'

export const Route = createFileRoute('/copilots')({
  component: RouteComponent,
})

export function RouteComponent() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const router = useRouter()
  const canGoBack = useCanGoBack()
  const routerState = useRouterState()
  const isSmallScreen = useIsSmallScreen()
  const store = useMyCopilots()

  const pathname = routerState.location.pathname
  const locationSearch = routerState.location.search as { q?: string; tab?: string; searching?: boolean }
  const isOnSearchPage = pathname.includes('/copilots/search')
  const searchTerm = isOnSearchPage ? (locationSearch.q ?? '') : ''
  // Search opened on the list is a history entry of its own; results replace it, so one back always leaves search.
  const smallSearchOpen = isOnSearchPage || locationSearch.searching === true
  const subPageTitle = pathname.includes('/copilots/search') ? t('Search') : null

  const handleRootClick = () => {
    navigate({ to: '/copilots' })
  }

  const handleSearch = (term: string) => {
    const value = term.trim()

    if (!value) {
      // Small screens leave search only through the back arrow, Escape or system back.
      if (isOnSearchPage && !isSmallScreen) {
        router.history.back()
      }
      return
    }

    navigate({
      to: '/copilots/search',
      search: {
        q: value,
      },
      ...(isOnSearchPage || smallSearchOpen ? { replace: true } : {}),
    } as never)
  }

  const openSmallSearch = () => {
    navigate({
      to: '/copilots',
      search: { tab: locationSearch.tab === 'featured' ? 'featured' : undefined, searching: true },
    })
  }

  // Wide layouts show the search page as a breadcrumb in the title bar; small screens keep one centered title.
  const title =
    subPageTitle && !isSmallScreen ? (
      <Flex align="center" gap="xxs" miw={0}>
        <Text
          component="button"
          type="button"
          fz={14}
          lh="20px"
          c="chatbox-secondary"
          className="controls cursor-pointer border-0 bg-transparent p-0 hover:text-chatbox-tint-primary"
          onClick={handleRootClick}
        >
          {t('My Copilots')}
        </Text>
        <ScalableIcon icon={IconChevronRight} size={16} className="text-chatbox-tint-tertiary" />
        <Text component="h1" fw={600} fz={14} lh="20px" m={0} truncate="end">
          {subPageTitle}
        </Text>
      </Flex>
    ) : (
      subPageTitle || t('My Copilots')
    )

  // Search sits on top of the tab it started from, so leaving goes back to that tab.
  const exitSmallSearch = () => {
    if (canGoBack) router.history.back()
    else
      navigate({
        to: '/copilots',
        search: { tab: locationSearch.tab === 'featured' ? 'featured' : undefined },
        replace: true,
      })
  }

  // Small screens replace the whole header with a back arrow and the search field while searching.
  if (isSmallScreen && smallSearchOpen) {
    return (
      <Page
        title={
          <div className="w-full">
            <CopilotSearchField
              fullWidth
              autoFocus
              defaultValue={searchTerm}
              onSearch={handleSearch}
              onEscape={exitSmallSearch}
              clearOnly
            />
          </div>
        }
        left={
          <IconButton
            className="controls"
            icon={IconChevronLeft}
            size="lg"
            iconSize={ICON_SIZE.touch}
            aria-label={t('Exit search')}
            onClick={exitSmallSearch}
          />
        }
      >
        <CopilotSearchModeContext.Provider value>
          <Outlet />
        </CopilotSearchModeContext.Provider>
      </Page>
    )
  }

  return (
    <Page
      title={title}
      right={
        isSmallScreen ? (
          <Flex align="center" className="controls">
            <IconButton
              icon={IconSearch}
              size="lg"
              iconSize={ICON_SIZE.touch}
              aria-label={t('Search copilots...')}
              onClick={openSmallSearch}
            />
            <IconButton
              icon={IconPlus}
              size="lg"
              iconSize={ICON_SIZE.touch}
              aria-label={t('New')}
              onClick={() => openCopilotEditor(null, store)}
            />
          </Flex>
        ) : (
          <Flex align="center" gap="xs" className="controls">
            <CopilotSearchField
              defaultValue={searchTerm}
              // The root layout remounts the page on every path change, so the results page refocuses the field to keep typing.
              autoFocus={Boolean(searchTerm)}
              onSearch={handleSearch}
            />
            <Button
              variant="default"
              size="xs"
              leftSection={<ScalableIcon icon={IconPlus} size={ICON_SIZE.inline} strokeWidth={ICON_STROKE_WIDTH} />}
              onClick={() => openCopilotEditor(null, store)}
            >
              {t('New')}
            </Button>
          </Flex>
        )
      }
    >
      <Outlet />
    </Page>
  )
}
