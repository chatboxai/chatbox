import { getExpansionPackPath } from '@chatbox/core/domain/settings'
import type { ChatboxAIPlanType, Message } from '@shared/types'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ChatTrackingContext } from '@/analytics/chat'
import { trackTokenExhaustedCard } from '@/analytics/token-exhausted-card'
import { rendererApplication } from '@/app/renderer-application'
import { navigateToSettings } from '@/modals/settings-navigation'
import { openLinkWithAuth } from '@/packages/openLinkWithAuth'
import { buildChatboxUrl } from '@/packages/remote'
import platform from '@/platform'
import { useLanguage, useSettingsStore } from '@/stores/settingsStore'
import type { MessageErrorPresentation } from './message-error-presentation'
import { QuotaExhaustedCard } from './QuotaExhaustedCard'

type QuotaPresentation = Extract<MessageErrorPresentation, { kind: 'quota' }>

const useSessionHeader = (sessionId: string | null) => rendererApplication.sessionHooks.useSessionHeader(sessionId)

export function QuotaExhaustedError(props: {
  msg: Message
  sessionId?: string
  licensePlan?: ChatboxAIPlanType
  presentation: QuotaPresentation
}) {
  const { msg, sessionId, licensePlan, presentation } = props
  const language = useLanguage()
  const { t } = useTranslation()
  const licenseKey = useSettingsStore((state) => state.licenseKey)
  const [linkState, setLinkState] = useState<'idle' | 'opening' | 'failed'>('idle')
  const liteQuota = licensePlan === 'lite' && presentation.cardKind === 'quota-exhausted' && licenseKey
  const sessionQuery = useSessionHeader(sessionId ?? null)
  const trackingMode = sessionQuery.isFetched
    ? sessionQuery.session?.settings?.agentMode?.value === 'on'
      ? 'work_mode'
      : 'chat_mode'
    : undefined
  const trackingContext = useMemo<ChatTrackingContext | null>(
    () =>
      sessionId && trackingMode
        ? {
            sessionId,
            mode: trackingMode,
            provider: msg.aiProvider,
            model: msg.model,
          }
        : null,
    [msg.aiProvider, msg.model, sessionId, trackingMode]
  )
  const trackingPlan =
    presentation.cardKind === 'free-quota-exhausted' || presentation.cardKind === 'free-ocr-quota-exhausted'
      ? 'free'
      : licensePlan

  useEffect(() => {
    if (!trackingContext) return
    trackTokenExhaustedCard('exposure', {
      ...trackingContext,
      action: presentation.action,
      plan: trackingPlan,
    })
  }, [presentation.action, trackingContext, trackingPlan])

  const handleAction = useCallback(() => {
    if (trackingContext) {
      trackTokenExhaustedCard('click', {
        ...trackingContext,
        action: presentation.action,
        plan: trackingPlan,
      })
    }
    platform.openLink(
      buildChatboxUrl(`/redirect_app/view_more_plans/${language}?utm_source=app&utm_content=msg_quota_exhausted`)
    )
  }, [language, presentation.action, trackingContext, trackingPlan])

  const handleConfigureOcr = useCallback(() => {
    navigateToSettings('/default-models')
  }, [])

  return (
    <QuotaExhaustedCard
      kind={presentation.cardKind}
      action={presentation.action}
      onAction={handleAction}
      actionError={liteQuota && linkState === 'failed' ? t<string>('Failed to open link') : undefined}
      description={
        liteQuota
          ? t<string>(
              'You have used all your points for this period. Upgrade your plan for more points and access to advanced models, or keep your current plan and buy more points to continue.'
            )
          : undefined
      }
      secondaryActions={
        liteQuota
          ? [
              {
                label: t<string>('Buy more points'),
                loading: linkState === 'opening',
                onClick: async () => {
                  setLinkState('opening')
                  try {
                    if (trackingContext)
                      trackTokenExhaustedCard('click', {
                        ...trackingContext,
                        action: 'buy-expansion-pack',
                        plan: licensePlan,
                      })
                    await openLinkWithAuth(buildChatboxUrl(getExpansionPackPath(liteQuota, language)))
                    setLinkState('idle')
                  } catch {
                    setLinkState('failed')
                  }
                },
              },
            ]
          : undefined
      }
      onConfigureOcr={handleConfigureOcr}
    />
  )
}
