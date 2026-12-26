import { CHATBOX_AI_ENABLED } from '@shared/open-build'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import { useEffect } from 'react'
import { ChatboxAISettings } from './-components/ChatboxAISettings'

export const Route = createFileRoute('/settings/provider/chatbox-ai/')({ component: RouteComponent })

export function RouteComponent() {
  const router = useRouter()
  useEffect(() => {
    if (!CHATBOX_AI_ENABLED) {
      void router.navigate({ to: '/settings/provider', replace: true })
    }
  }, [router])
  if (!CHATBOX_AI_ENABLED) return null
  return <ChatboxAISettings padded />
}
