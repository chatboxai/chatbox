import { Anchor, Flex, Image, Popover, SimpleGrid, Text, UnstyledButton } from '@mantine/core'
import { IconArrowUpRight, IconChevronDown, IconFileText, IconHelpCircle, IconMessageReport } from '@tabler/icons-react'
import { createFileRoute } from '@tanstack/react-router'
import { forwardRef, type ReactNode, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ICON_SIZE, ICON_STROKE_WIDTH } from '@/components/common/IconButton'
import { ScalableIcon } from '@/components/common/ScalableIcon'
import BrandGithub from '@/components/icons/BrandGithub'
import BrandRedNote from '@/components/icons/BrandRedNote'
import BrandWechat from '@/components/icons/BrandWechat'
import {
  SettingSwitchRow,
  SettingsListItem,
  SettingsPage,
  SettingsSection,
  useSettingsDensity,
} from '@/components/settings/SettingsLayout'
import { AppVersionHeader, UpdateStatusCard } from '@/components/settings/UpdateStatus'
import { useIsSmallScreen } from '@/hooks/useScreenChange'
import useVersion from '@/hooks/useVersion'
import { buildChatboxUrl } from '@/packages/remote'
import platform from '@/platform'
import IMG_WECHAT_QRCODE from '@/static/wechat_qrcode.png'
import { useLanguage, useSettingsStore } from '@/stores/settingsStore'

export const Route = createFileRoute('/settings/about')({
  component: RouteComponent,
})

export function RouteComponent() {
  const { t } = useTranslation()
  const version = useVersion()
  const language = useLanguage()
  const autoLaunch = useSettingsStore((s) => s.autoLaunch)
  const autoUpdate = useSettingsStore((s) => s.autoUpdate)
  const betaUpdate = useSettingsStore((s) => s.betaUpdate)
  const setSettings = useSettingsStore((s) => s.setSettings)
  const helpLanguage = language.split('-')[0] || 'en'
  const hasVersion = /\d/.test(version.version)
  const isSmallScreen = useIsSmallScreen()
  const [wechatOpened, setWechatOpened] = useState(false)

  return (
    <SettingsPage title={t('About & Updates')} description={t('Version, updates and startup behavior.')}>
      <SettingsSection>
        <SettingRow
          settingId="version"
          label={
            <Flex align="center" gap="sm">
              <Image src={iconPNG} w={32} h={32} radius="md" />
              <span>Chatbox{hasVersion ? ` ${version.version}` : ''}</span>
            </Flex>
          }
          control={<UpdateSection language={language} needCheckUpdate={version.needCheckUpdate} />}
        />
        <SettingRow
          settingId="about-chatbox"
          label={t('About Chatbox')}
          control={
            <Button
              // The app router, not the settings one: settings can be open as an overlay whose
              // own router has no About page.
              onClick={() => void router.navigate({ to: '/about' })}
              variant="subtle"
              color="chatbox-gray"
              size="compact-sm"
              rightSection={<ScalableIcon icon={IconChevronRight} size={16} />}
            >
              {t('View')}
            </Button>
          }
        />
      </SettingsSection>
      {platform.type === 'desktop' && (
        <SettingsSection title={t('Startup & updates')}>
          {/* biome-ignore lint/nursery/useUniqueElementIds: Setting ids are stable settings-search anchors. */}
          <SettingSwitchRow
            settingId="auto-launch"
            label={t('Launch at system startup')}
            checked={autoLaunch}
            onChange={(checked) => setSettings({ autoLaunch: checked })}
          />
          {/* biome-ignore lint/nursery/useUniqueElementIds: Setting ids are stable settings-search anchors. */}
          <SettingSwitchRow
            settingId="auto-update"
            label={t('Automatic updates')}
            checked={autoUpdate}
            onChange={(checked) => setSettings({ autoUpdate: checked })}
          />
          {/* biome-ignore lint/nursery/useUniqueElementIds: Setting ids are stable settings-search anchors. */}
          <SettingSwitchRow
            settingId="beta-update"
            label={t('Beta updates')}
            description={t('Get new features earlier; beta builds may be less stable.')}
            checked={betaUpdate}
            onChange={(checked) => setSettings({ betaUpdate: checked })}
          />
        </SettingsSection>
      )}
      <SettingsSection title={t('Help & feedback')}>
        <LinkRow
          icon={rowIcon(IconFileText)}
          label={t('Changelog')}
          meta={
            hasVersion && !isSmallScreen
              ? (t("What's new in {{version}}", { version: version.version }) ?? undefined)
              : undefined
          }
          onClick={() => platform.openLink(`https://chatboxai.app/${helpLanguage}/help-center/changelog`)}
        />
        <LinkRow
          icon={rowIcon(IconHelpCircle)}
          label={t('FAQs')}
          onClick={() => platform.openLink(`https://chatboxai.app/${helpLanguage}/help-center/chatbox-ai-service-faqs`)}
        />
        <LinkRow
          icon={rowIcon(IconMessageReport)}
          label={t('Feedback')}
          onClick={() => platform.openLink(buildChatboxUrl(`/redirect_app/feedback/${language}`))}
        />
      </SettingsSection>
      {isSmallScreen ? (
        // Small screens list the community accounts as rows of one group; WeChat expands its QR code in place.
        <SettingsSection title={t('Community')}>
          <LinkRow
            icon={<BrandGithub className="h-4 w-4" />}
            label="GitHub"
            description="chatboxai/chatbox"
            onClick={() => platform.openLink('https://github.com/chatboxai/chatbox')}
          />
          <LinkRow
            icon={<BrandRedNote className="h-4 w-4" />}
            label={t('RedNote')}
            description={t('Chatbox official account')}
            onClick={() => platform.openLink('https://www.xiaohongshu.com/user/profile/67b581b6000000000e01d11f')}
          />
          <LinkRow
            icon={<BrandWechat className="h-4 w-4" />}
            label={t('WeChat')}
            description={t('Click to show QR code')}
            expanded={wechatOpened}
            onClick={() => setWechatOpened((opened) => !opened)}
          />
          {wechatOpened && (
            <SettingsListItem className="justify-center">
              <Image src={IMG_WECHAT_QRCODE} alt={t('QR Code')} w={160} h={160} />
            </SettingsListItem>
          )}
        </SettingsSection>
      ) : (
        <SettingsSection title={t('Community')}>
          <SimpleGrid cols={{ base: 1, xs: 3 }} spacing="xs">
            <CommunityCard
              icon={<BrandGithub className="h-4 w-4" />}
              title="GitHub"
              description="chatboxai/chatbox"
              onClick={() => platform.openLink('https://github.com/chatboxai/chatbox')}
            />
            <CommunityCard
              icon={<BrandRedNote className="h-4 w-4" />}
              title={t('RedNote')}
              description={t('Chatbox official account')}
              onClick={() => platform.openLink('https://www.xiaohongshu.com/user/profile/67b581b6000000000e01d11f')}
            />
            <Popover position="top" withArrow shadow="md">
              <Popover.Target>
                <CommunityCard
                  icon={<BrandWechat className="h-4 w-4" />}
                  title={t('WeChat')}
                  description={t('Click to show QR code')}
                />
              </Popover.Target>
              <Popover.Dropdown>
                <Image src={IMG_WECHAT_QRCODE} alt={t('QR Code')} w={160} h={160} />
              </Popover.Dropdown>
            </Popover>
          </SimpleGrid>
        </SettingsSection>
      )}
      <Flex gap={isSmallScreen ? 20 : 'md'} wrap="wrap" justify={isSmallScreen ? 'center' : undefined} px="xxs" pb="md">
        <FooterLink href={buildChatboxUrl(`/redirect_app/homepage/${language}`)}>{t('Official Site')}</FooterLink>
        <FooterLink href="https://chatboxai.app/privacy">{t('Privacy Policy')}</FooterLink>
        <FooterLink href="https://chatboxai.app/terms">{t('User Terms')}</FooterLink>
      </Flex>
    </SettingsPage>
  )
}

/** A real link, so it is focusable and opens with Enter; the platform opens it like other external links. */
function FooterLink({ href, children }: { href: string; children: ReactNode }) {
  const isSmallScreen = useIsSmallScreen()
  return (
    <Anchor
      href={href}
      target="_blank"
      fz={isSmallScreen ? 13 : 12}
      c={isSmallScreen ? 'chatbox-secondary' : 'chatbox-tertiary'}
      underline="hover"
      onClick={(event) => {
        event.preventDefault()
        platform.openLink(href)
      }}
    >
      {children}
    </Anchor>
  )
}

/**
 * A row that opens a page or toggles content; the whole row is the button. It reuses the settings
 * row classes so it keeps the section's padding and hairline separators.
 */
function LinkRow({
  icon,
  label,
  description,
  meta,
  expanded,
  onClick,
}: {
  icon: ReactNode
  label: ReactNode
  description?: ReactNode
  meta?: string
  /** Set for a row that expands content in place; it then shows a chevron instead of the external-link arrow. */
  expanded?: boolean
  onClick: () => void
}) {
  const density = useSettingsDensity()
  return (
    <UnstyledButton
      data-density={density}
      aria-expanded={expanded}
      onClick={onClick}
      className="settings-row flex w-full min-w-0 flex-col text-left transition-colors first:rounded-t-[inherit] last:rounded-b-[inherit] hover:bg-chatbox-background-secondary"
    >
      <div className="settings-row-main">
        <Flex align="center" gap="sm" className="settings-row-label min-w-0">
          <Flex className="flex-none text-chatbox-tint-secondary">{icon}</Flex>
          <div className="min-w-0">
            <Text fz={14} fw={500} lh="20px" c="chatbox-primary">
              {label}
            </Text>
            {description && (
              <Text fz={12} lh="18px" c="chatbox-tertiary" truncate>
                {description}
              </Text>
            )}
          </div>
        </Flex>
        <Flex align="center" gap="xs" className="settings-row-control">
          {meta && (
            <Text fz={12} lh="18px" c="chatbox-tertiary">
              {meta}
            </Text>
          )}
          <ScalableIcon
            icon={expanded === undefined ? IconArrowUpRight : IconChevronDown}
            size={ICON_SIZE.inline}
            strokeWidth={ICON_STROKE_WIDTH}
            className={`text-chatbox-tint-tertiary transition-transform ${expanded ? 'rotate-180' : ''}`}
          />
        </Flex>
      </div>
    </UnstyledButton>
  )
}

const rowIcon = (icon: typeof IconFileText) => (
  <ScalableIcon icon={icon} size={ICON_SIZE.inline} strokeWidth={ICON_STROKE_WIDTH} />
)

interface CommunityCardProps {
  icon: ReactNode
  title: ReactNode
  description: ReactNode
  onClick?: () => void
}

/** A community account; forwards its ref so it can anchor the WeChat QR popover. */
const CommunityCard = forwardRef<HTMLButtonElement, CommunityCardProps>(
  ({ icon, title, description, onClick, ...props }, ref) => (
    <UnstyledButton
      ref={ref}
      {...props}
      onClick={onClick}
      className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-solid border-chatbox-border-primary bg-chatbox-background-primary px-sm py-xs text-left transition-colors hover:bg-chatbox-background-secondary"
    >
      <Flex align="center" gap={6}>
        {icon}
        <Text fz={14} fw={500} lh="20px" c="chatbox-primary">
          {title}
        </Text>
      </Flex>
      <Text fz={12} lh="18px" c="chatbox-tertiary" truncate>
        {description}
      </Text>
    </UnstyledButton>
  )
)
CommunityCard.displayName = 'CommunityCard'
