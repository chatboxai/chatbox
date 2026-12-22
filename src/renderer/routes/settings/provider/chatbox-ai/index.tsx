import { createFileRoute } from '@tanstack/react-router'
import { Text } from '@mantine/core'

export const Route = createFileRoute('/settings/provider/chatbox-ai/')({ component: RouteComponent })

export function RouteComponent() {
  return <Text p="lg">Chatbox AI subscriptions are disabled. Configure OpenRouter or a local model instead.</Text>
}
