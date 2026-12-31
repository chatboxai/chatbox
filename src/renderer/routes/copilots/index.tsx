import { Anchor, Button, Flex, Stack, Tabs, Text } from '@mantine/core'
import { IconInfoCircle, IconUsers } from '@tabler/icons-react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { zodValidator } from '@tanstack/zod-adapter'
import { useContext } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { z } from 'zod'
import { ScalableIcon } from '@/components/common/ScalableIcon'
import { settingsHighlightStore } from '@/components/settings/SettingsLayout'
import { useMyCopilots } from '@/hooks/useCopilots'
import { useIsSmallScreen } from '@/hooks/useScreenChange'
import { navigateToSettings } from '@/modals/settings-navigation'
import CopilotItem, { CopilotCollection } from './-components/CopilotItem'
import { CopilotSearchModeContext } from './-components/CopilotSearchField'
import { openCopilotEditor } from './-components/copilotActions'
import FeaturedCopilotList from './-components/FeaturedCopilotList'

const searchSchema = z.object({
  tab: z.enum(['mine', 'featured']).optional().catch(undefined),
  /** Small screens open search as its own history entry, so back (including system back) closes it. */
  searching: z.boolean().optional().catch(undefined),
})

type CopilotsTab = 'mine' | 'featured'

export const Route = createFileRoute('/copilots/')({
  component: Copilots,
  validateSearch: zodValidator(searchSchema),
})

function Copilots() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { tab = 'mine' } = Route.useSearch()
  const store = useMyCopilots()
  const isSmallScreen = useIsSmallScreen()
  const searching = useContext(CopilotSearchModeContext)

  const setTab = (value: CopilotsTab) => {
    // Switching tabs from the empty state while searching keeps search open, so one back still leaves it.
    navigate({
      to: '/copilots',
      state: true,
      search: (prev: z.infer<typeof searchSchema>) => ({ ...prev, tab: value }),
      replace: true,
    })
  }

  return (
    <Tabs
      value={tab}
      onChange={(value) => (value === 'mine' || value === 'featured') && setTab(value)}
      keepMounted={false}
      classNames={{
        list: 'px-md',
        // Small screens use 44px tabs; the unselected tab is medium weight in the secondary color.
        tab: isSmallScreen
          ? 'px-0 py-3 mr-6 text-sm font-medium text-chatbox-tint-secondary data-[active]:font-semibold data-[active]:text-chatbox-tint-primary'
          : 'px-0 py-2.5 mr-5 text-sm font-semibold text-chatbox-tint-tertiary data-[active]:text-chatbox-tint-primary',
      }}
    >
      {!searching && (
        <Tabs.List>
          <Tabs.Tab
            value="mine"
            rightSection={
              <Text span fz={isSmallScreen ? 13 : 12} fw={400} c="chatbox-tertiary">
                {store.copilots.length || null}
              </Text>
            }
          >
            {t('Mine')}
          </Tabs.Tab>
          <Tabs.Tab value="featured">{t('Featured')}</Tabs.Tab>
        </Tabs.List>
      )}

      <div className="max-w-7xl p-md">
        <Tabs.Panel value="mine">
          <MyCopilotList onBrowseFeatured={() => setTab('featured')} onCreate={() => openCopilotEditor(null, store)} />
        </Tabs.Panel>
        <Tabs.Panel value="featured">
          <FeaturedCopilotList />
        </Tabs.Panel>
      </div>
    </Tabs>
  )
}

function MyCopilotList({ onBrowseFeatured, onCreate }: { onBrowseFeatured: () => void; onCreate: () => void }) {
  const { t } = useTranslation()
  const { copilots } = useMyCopilots()
  const isSmallScreen = useIsSmallScreen()

  if (copilots.length === 0) {
    return (
      <Stack align="center" gap={10} py={48} className="text-center">
        <Flex
          w={48}
          h={48}
          align="center"
          justify="center"
          className="rounded-xl bg-chatbox-background-gray-secondary text-chatbox-tint-tertiary"
        >
          <ScalableIcon icon={IconUsers} size={24} />
        </Flex>
        <Text fz={15} fw={600}>
          {t('No copilots yet')}
        </Text>
        <Text fz={13} c="chatbox-secondary" maw={340}>
          {t('Save prompts you use often as copilots, then start a chat with one click.')}
        </Text>
        <Flex gap={8} mt={4}>
          <Button radius="md" variant="default" onClick={onCreate}>
            {t('New Copilot')}
          </Button>
          <Button radius="md" variant="default" onClick={onBrowseFeatured}>
            {t('Browse featured')}
          </Button>
        </Flex>
      </Stack>
    )
  }

  const sorted = [...copilots.filter((item) => item.starred), ...copilots.filter((item) => !item.starred)]

  return (
    <Stack gap={14}>
      <CopilotCollection>
        {sorted.map((copilot) => (
          <CopilotItem key={copilot.id} copilot={copilot} />
        ))}
      </CopilotCollection>
      <Flex align="center" gap={6} className="text-chatbox-tint-tertiary">
        <ScalableIcon icon={IconInfoCircle} size={14} className="flex-none" />
        <Text fz={12} c="inherit">
          <Trans
            i18nKey="Pinned copilots come first. Whether My Copilots appear on new chats is set in <Link>Settings › Chat</Link>."
            components={{
              Link: (
                <Anchor
                  component="button"
                  type="button"
                  fz={12}
                  c={isSmallScreen ? undefined : 'chatbox-secondary'}
                  onClick={() => {
                    navigateToSettings('/chat')
                    settingsHighlightStore.getState().highlight('show-copilots')
                  }}
                />
              ),
            }}
          />
        </Text>
      </Flex>
    </Stack>
  )
}
