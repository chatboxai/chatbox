import { createFileRoute } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { SettingsPage } from '@/components/settings/SettingsLayout'
import { TokenUsageDashboard } from '@/components/settings/token-usage/TokenUsageDashboard'

export const Route = createFileRoute('/settings/token-usage')({
  component: RouteComponent,
})

export function RouteComponent() {
  const { t } = useTranslation()
  return (
    <SettingsPage
      title={t('Token Usage')}
      description={t('Tokens used by every model request. Usage stays on your device and is included in backups.')}
    >
      <TokenUsageDashboard />
    </SettingsPage>
  )
}
