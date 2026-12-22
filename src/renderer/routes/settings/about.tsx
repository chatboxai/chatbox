import { Button, Flex, Image, Stack, Text, Title } from '@mantine/core'
import { getDefaultInterfaceColors } from '@shared/theme-colors'
import { createFileRoute } from '@tanstack/react-router'
import { SettingSwitchRow, SettingsPage, SettingsSection } from '@/components/settings/SettingsLayout'
import platform from '@/platform'
import freeaiLogo from '@/static/freeai-desk.png'
import { useSettingsStore } from '@/stores/settingsStore'

export const Route = createFileRoute('/settings/about')({ component: RouteComponent })

export function RouteComponent() {
  const autoLaunch = useSettingsStore((s) => s.autoLaunch)
  const setSettings = useSettingsStore((s) => s.setSettings)
  return (
    <SettingsPage title="About FreeAI Desk" description="Free AI. Your desktop.">
      <Flex gap="lg" align="center" px="sm" py="md">
        <Image src={freeaiLogo} w={76} h={76} alt="FreeAI Desk" />
        <Stack gap={4}>
          <Title order={2}>FreeAI Desk</Title>
          <Text c="dimmed" size="sm">Development preview · GPL-3.0</Text>
          <Text size="sm">Local-first chat for free OpenRouter models, Ollama and LM Studio.</Text>
        </Stack>
      </Flex>
      <SettingsSection title="Appearance" bare>
        <Stack px="sm" py="xs" gap="xs" align="flex-start">
          <Text size="sm">Apply the FreeAI Desk colours to both light and dark mode. This replaces your current interface colour selection, not your chat history.</Text>
          <Button variant="light" onClick={() => setSettings({ interfaceColors: getDefaultInterfaceColors() })}>
            Apply FreeAI Desk colours
          </Button>
        </Stack>
      </SettingsSection>
      {platform.type === 'desktop' && (
        <SettingsSection title="Startup">
          <SettingSwitchRow
            settingId="auto-launch"
            label="Launch at system startup"
            checked={autoLaunch}
            onChange={(checked) => setSettings({ autoLaunch: checked })}
          />
        </SettingsSection>
      )}
      <SettingsSection title="Updates" bare>
        <Text size="sm" px="sm" py="xs">Upstream automatic updates are disabled to protect this independent fork. Future FreeAI Desk releases will be installed manually.</Text>
      </SettingsSection>
      <SettingsSection title="Credits and licence" bare>
        <Stack gap="sm" px="sm" py="xs" align="flex-start">
          <Text size="sm">FreeAI Desk is an independent modified fork of Chatbox Community Edition by the Chatbox contributors. It retains the upstream GPL-3.0 licence and is not affiliated with Chatbox AI or OpenRouter.</Text>
          <Button variant="light" onClick={() => platform.openLink('https://github.com/chatboxai/chatbox')}>Original project on GitHub</Button>
          <Button variant="subtle" onClick={() => platform.openLink('https://github.com/chatboxai/chatbox/blob/main/LICENSE')}>Upstream licence</Button>
        </Stack>
      </SettingsSection>
    </SettingsPage>
  )
}
