import { ActionIcon, Text } from '@mantine/core'
import { ChatboxAIAPIError } from '@shared/models/errors'
import type { ImageGeneration } from '@shared/types'
import {
  IconArrowUpRight,
  IconCheck,
  IconCopy,
  IconPencil,
  IconPlayerPlay,
  IconRefresh,
  IconSettings,
} from '@tabler/icons-react'
import { Trans, useTranslation } from 'react-i18next'
import { QuotaExhaustedCard } from '@/components/chat/QuotaExhaustedCard'
import { ErrorNotice, ErrorNoticeAction, ErrorNoticeActions, ErrorNoticeDetails } from '@/components/common/ErrorNotice'
import classes from '@/components/common/ErrorNotice.module.css'
import LinkTargetBlank from '@/components/common/Link'
import { AppTooltip as Tooltip } from '@/components/ui/tooltip'
import { useCopied } from '@/hooks/useCopied'
import { navigateToSettings } from '@/modals/settings-navigation'
import { trackingEvent } from '@/packages/event'
import { buildChatboxUrl } from '@/packages/remote'
import platform from '@/platform'
import * as settingActions from '@/stores/settingActions'
import { useSettingsStore } from '@/stores/settingsStore'

export interface ImageGenerationErrorTipsProps {
  record: ImageGeneration
  onEdit?: () => void
  onRetry: () => void
  /** Set when the record still holds its provider task ID, so the existing task can be polled again without a new request. */
  onResume?: () => void
  isRetrying: boolean
}

type ImageGenerationTaskErrorCode = 'image_generation_failed' | 'image_content_moderation_blocked' | 'ai_provider_error'

function isImageGenerationTaskErrorCode(errorCode: unknown): errorCode is ImageGenerationTaskErrorCode {
  return (
    errorCode === 'image_generation_failed' ||
    errorCode === 'image_content_moderation_blocked' ||
    errorCode === 'ai_provider_error'
  )
}

function ImageGenerationTaskErrorMessage({ errorCode }: { errorCode: ImageGenerationTaskErrorCode }) {
  switch (errorCode) {
    case 'image_content_moderation_blocked':
      return <Trans i18nKey="Please change your prompt or reference images and try again." />
    case 'ai_provider_error':
      return <Trans i18nKey="The AI provider is temporarily unavailable. Please try again later." />
    case 'image_generation_failed':
      return <Trans i18nKey="Image generation failed. Please try again." />
  }
  return null
}

export function ImageGenerationErrorTips({
  record,
  onRetry,
  onEdit,
  onResume,
  isRetrying,
}: ImageGenerationErrorTipsProps) {
  const { t, i18n } = useTranslation()
  const plan = useSettingsStore((state) => state.licenseDetail?.plan)

  const chatboxAIErrorDetail =
    typeof record.errorCode === 'number' ? ChatboxAIAPIError.getDetail(record.errorCode) : null
  const imageGenerationTaskErrorCode = isImageGenerationTaskErrorCode(record.errorCode) ? record.errorCode : undefined
  // Task ID leads, so the folded details line shows the identifier support asks for first.
  const errorDebugInfo = [
    record.taskId ? `Task ID: ${record.taskId}` : undefined,
    record.errorItemUuid ? `UUID: ${record.errorItemUuid}` : undefined,
  ].filter((item): item is string => !!item)
  const showErrorDebugInfo = Boolean(
    (chatboxAIErrorDetail || imageGenerationTaskErrorCode) && errorDebugInfo.length > 0
  )
  const { copied, copy } = useCopied(errorDebugInfo.join('\n'))
  const isLicenseError =
    chatboxAIErrorDetail &&
    (chatboxAIErrorDetail.name.startsWith('license_') || chatboxAIErrorDetail.name === 'expired_license')
  const needsLogin = chatboxAIErrorDetail?.name === 'license_key_required'
  const needsPlan =
    chatboxAIErrorDetail &&
    ['expired_license', 'license_upgrade_required', 'license_downgraded'].includes(chatboxAIErrorDetail.name)
  const isModerationBlocked = record.errorCode === 'image_content_moderation_blocked'
  const title = isLicenseError
    ? t('Sign in or upgrade required')
    : isModerationBlocked
      ? t('Content not allowed')
      : record.errorCode === 'ai_provider_error'
        ? t('Service temporarily unavailable')
        : t('Generation Failed')
  const openMorePlans = () => {
    platform.openLink(
      buildChatboxUrl(
        `/redirect_app/view_more_plans/${settingActions.getLanguage()}?utm_source=app&utm_content=image_creator_upgrade_required`
      )
    )
    trackingEvent('click_view_more_plans_button_from_image_creator', {
      event_category: 'user',
    })
  }

  if (chatboxAIErrorDetail?.name === 'image_points_insufficient' || record.errorCode === 'image_points_insufficient') {
    const canUpgrade = plan === 'lite' || plan === 'pro' || plan === 'free'
    const locale = i18n.language.startsWith('zh') ? 'zh' : 'en'
    const buy = () => platform.openLink(buildChatboxUrl(`/${locale}/user`))
    return (
      <QuotaExhaustedCard
        kind="quota-exhausted"
        title={t<string>('Insufficient points')}
        description={
          canUpgrade
            ? t<string>(
                'Your monthly image quota is used up, and you do not have enough compute points to generate images.\nPlease upgrade your plan or buy an expansion pack.'
              )
            : t<string>(
                'Your monthly image quota is used up, and you do not have enough compute points to generate images.\nPlease buy an expansion pack for more points.'
              )
        }
        action={canUpgrade ? 'upgrade-plan' : 'buy-expansion-pack'}
        onAction={canUpgrade ? () => platform.openLink(buildChatboxUrl(`/${locale}/pricing`)) : buy}
        secondaryActions={[
          ...(canUpgrade ? [{ label: t('Buy expansion pack'), onClick: buy }] : []),
          { label: t('Retry'), onClick: onRetry, loading: isRetrying },
        ]}
      />
    )
  }

  return (
    <ErrorNotice title={title}>
      {chatboxAIErrorDetail ? (
        <Text size="sm" c="chatbox-secondary" lh="20px" className={classes.tip}>
          <Trans
            i18nKey={chatboxAIErrorDetail.i18nKey}
            values={{
              model: record.model.modelId,
            }}
            components={{
              OpenSettingButton: (
                <Text
                  component="span"
                  className="cursor-pointer hover:underline"
                  c="chatbox-brand"
                  onClick={() => navigateToSettings()}
                />
              ),
              OpenMorePlanButton: (
                <Text
                  component="span"
                  className="cursor-pointer hover:underline"
                  c="chatbox-brand"
                  onClick={openMorePlans}
                />
              ),
              LinkToHomePage: <LinkTargetBlank href="https://chatboxai.app" />,
            }}
          />
        </Text>
      ) : imageGenerationTaskErrorCode ? (
        <Text size="sm" c="chatbox-secondary" lh="20px" className={classes.tip}>
          <ImageGenerationTaskErrorMessage errorCode={imageGenerationTaskErrorCode} />
        </Text>
      ) : (
        <Text size="sm" c="chatbox-secondary" lh="20px" className="whitespace-pre-wrap break-words">
          {record.error}
        </Text>
      )}

      <ErrorNoticeActions>
        {isLicenseError ? (
          <ErrorNoticeAction
            icon={needsPlan ? IconArrowUpRight : IconSettings}
            onClick={needsPlan ? openMorePlans : () => navigateToSettings('/provider/chatbox-ai')}
          >
            {needsLogin ? t('Login') : needsPlan ? t('View More Plans') : t('Settings')}
          </ErrorNoticeAction>
        ) : isModerationBlocked && onEdit ? (
          <ErrorNoticeAction icon={IconPencil} onClick={onEdit}>
            {t('Edit prompt')}
          </ErrorNoticeAction>
        ) : onResume ? (
          <>
            <ErrorNoticeAction icon={IconPlayerPlay} disabled={isRetrying} onClick={onResume}>
              {t('Resume Generation')}
            </ErrorNoticeAction>
            <ErrorNoticeAction icon={IconRefresh} tone="secondary" loading={isRetrying} onClick={onRetry}>
              {t('Retry')}
            </ErrorNoticeAction>
          </>
        ) : (
          <ErrorNoticeAction icon={IconRefresh} loading={isRetrying} onClick={onRetry}>
            {t('Retry')}
          </ErrorNoticeAction>
        )}
      </ErrorNoticeActions>

      {showErrorDebugInfo && (
        <ErrorNoticeDetails
          text={errorDebugInfo.join('\n')}
          summary={errorDebugInfo.length > 1 ? `${errorDebugInfo[0]}…` : undefined}
          actions={
            <Tooltip label={copied ? t('Copied') : t('Copy')} withArrow openDelay={500}>
              <ActionIcon
                className={classes.action}
                variant="subtle"
                size="sm"
                color="gray"
                onClick={copy}
                aria-label={t('Copy')}
              >
                {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
              </ActionIcon>
            </Tooltip>
          }
        />
      )}
    </ErrorNotice>
  )
}
