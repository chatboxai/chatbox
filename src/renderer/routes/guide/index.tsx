import { Box, Button, Flex, Image, Paper, Stack, Text, Title } from '@mantine/core'
import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { navigateToSettings } from '@/modals/settings-navigation'
import freeaiLogo from '@/static/freeai-desk.png'
import { onboardingStore } from '@/stores/onboardingStore'

export const Route = createFileRoute('/guide/')({ component: GuidePage })

function GuidePage() {
  const navigate = useNavigate()
  const setup = (provider: string) => {
    onboardingStore.getState().markCompleted()
    navigateToSettings('/provider/' + provider)
  }
  return (
    <Box h="100%" style={{ overflow: 'auto' }} p="xl">
      <Stack maw={680} mx="auto" mt={64} gap="xl">
        <Stack gap="xs">
          <Image src={freeaiLogo} w={56} h={56} alt="FreeAI Desk" />
          <Title order={1}>Welcome to FreeAI Desk</Title>
          <Text c="dimmed">Your chats are stored on this device. Choose free cloud inference or connect to a model running on your computer.</Text>
        </Stack>
        <Paper withBorder p="xl" radius="md">
          <Stack gap="sm">
            <Title order={3}>OpenRouter</Title>
            <Text size="sm">Use your own API key. Only free text-chat models are enabled. Free requests are subject to availability and rate limits.</Text>
            <Button onClick={() => setup('openrouter')}>Connect OpenRouter</Button>
          </Stack>
        </Paper>
        <Paper withBorder p="xl" radius="md">
          <Stack gap="sm">
            <Title order={3}>Local inference</Title>
            <Text size="sm">Connect to a running Ollama or LM Studio server on this computer. No cloud API key required.</Text>
            <Flex gap="sm" wrap="wrap">
              <Button variant="light" onClick={() => setup('ollama')}>Ollama</Button>
              <Button variant="light" onClick={() => setup('lm-studio')}>LM Studio</Button>
            </Flex>
          </Stack>
        </Paper>
        <Button variant="subtle" onClick={() => {
          onboardingStore.getState().markCompleted()
          void navigate({ to: '/', replace: true })
        }}>Continue to chats</Button>
      </Stack>
    </Box>
  )
}
