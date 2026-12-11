import { Anchor, Button, Text } from '@mantine/core'
import { IconCopy } from '@tabler/icons-react'
import { useTranslation } from 'react-i18next'
import { ScalableIcon } from '@/components/common/ScalableIcon'
import { StatusPill } from '@/components/settings/local-models/LocalModelsParts'
import { useServiceModelAvailability } from '@/packages/local-models/use-local-services'
import { copyToClipboard } from '@/packages/navigator'
import platform from '@/platform'

/**
 * Shown in a knowledge base's settings when its embedding model comes from Ollama or LM Studio and
 * the service isn't running or no longer has the model. The existing index is kept in both cases.
 */
export function ServiceModelNotice({ embeddingModel }: { embeddingModel: string | null | undefined }) {
  const { t } = useTranslation()
  const { availability, recheck, isChecking } = useServiceModelAvailability(embeddingModel)

  if (availability.state === 'service-unreachable') {
    const name = availability.service.name
    return (
      <div className="flex flex-wrap items-center gap-2.5 px-2.5 py-2 rounded-lg bg-chatbox-background-warning-secondary">
        <Text fz={13} className="flex-1 min-w-[200px]">
          {t(
            "This knowledge base uses {{model}} from {{service}}, and {{service}} isn't running. Open {{service}} first.",
            {
              model: availability.modelId,
              service: name,
            }
          )}
        </Text>
        <Button variant="default" size="compact-sm" loading={isChecking} onClick={recheck}>
          {t('Retry')}
        </Button>
      </div>
    )
  }

  if (availability.state !== 'model-missing') return null

  const { service, modelId } = availability
  const command = service.addModelCommand(modelId)
  return (
    <div className="flex flex-col gap-2.5 p-3 rounded-xl border border-solid border-chatbox-border-error">
      <div className="flex items-center gap-1.5">
        <StatusPill tone="error">{t('Model unavailable')}</StatusPill>
      </div>
      <Text fz={13} c="chatbox-secondary" lh="20px">
        {t(
          "{{model}} wasn't found in {{service}}. Run the command below in a terminal to add it again. The existing index is kept.",
          { model: modelId, service: service.name }
        )}
      </Text>
      <div className="flex items-center gap-2 py-1.5 pl-3 pr-1.5 rounded-lg border border-solid border-chatbox-border-primary bg-chatbox-background-gray-secondary">
        <code className="flex-1 min-w-0 text-xs leading-[18px] break-all">{command}</code>
        <Button
          variant="default"
          size="compact-xs"
          leftSection={<ScalableIcon icon={IconCopy} size={13} />}
          onClick={() => copyToClipboard(command)}
        >
          {t('Copy')}
        </Button>
      </div>
      <div className="flex items-center gap-3">
        <Anchor component="button" type="button" fz={13} onClick={() => platform.openLink(service.docsUrl)}>
          {t('{{service}} docs ↗', { service: service.name })}
        </Anchor>
        <Button variant="subtle" size="compact-sm" ml="auto" loading={isChecking} onClick={recheck}>
          {t('Check again')}
        </Button>
      </div>
    </div>
  )
}
