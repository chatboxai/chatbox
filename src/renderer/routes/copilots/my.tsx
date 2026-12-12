import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/copilots/my')({
  beforeLoad: () => {
    throw redirect({ to: '/copilots', search: { tab: 'mine' }, replace: true })
  },
})
