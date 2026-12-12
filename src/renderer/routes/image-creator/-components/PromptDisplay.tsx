import { Button, Flex, Stack, Text } from '@mantine/core'
import { IconCheck, IconCopy, IconRefresh } from '@tabler/icons-react'
import { useTranslation } from 'react-i18next'
import { ICON_STROKE_WIDTH } from '@/components/common/IconButton'
import { ScalableIcon } from '@/components/common/ScalableIcon'
import { useCopied } from '@/hooks/useCopied'

export interface PromptDisplayProps {
  prompt: string
  modelDisplayName: string
  referenceImageCount: number
  aspectRatio?: string
  onRegenerate?: () => void
  disabled?: boolean
}

/** The record's request: prompt, model · ratio · references, and actions to copy it or run it again. */
export function PromptDisplay({
  prompt,
  modelDisplayName,
  referenceImageCount,
  aspectRatio,
  onRegenerate,
  disabled,
}: PromptDisplayProps) {
  const { t } = useTranslation()
  const { copied, copy } = useCopied(prompt)
  return (
    <Stack gap={4} px="sm" py="xs" className="rounded-lg bg-chatbox-background-secondary">
      <Text fz={14} lh="22px" c="chatbox-primary" className="whitespace-pre-wrap break-words">
        {prompt}
      </Text>
      <Flex align="center" gap="xs" wrap="wrap">
        <Text fz={12} lh="18px" c="chatbox-tertiary" className="min-w-0 flex-1">
          {[
            modelDisplayName,
            aspectRatio === 'auto' ? t('Auto ratio') : aspectRatio,
            referenceImageCount > 0 ? t('{{count}} ref', { count: referenceImageCount }) : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </Text>
        <Flex gap={2} className="flex-none">
          <PromptAction icon={copied ? IconCheck : IconCopy} label={copied ? t('Copied') : t('Copy')} onClick={copy} />
          {onRegenerate && (
            <PromptAction icon={IconRefresh} label={t('Regenerate')} disabled={disabled} onClick={onRegenerate} />
          )}
        </Flex>
      </Flex>
    </Stack>
  )
}

function PromptAction({
  icon,
  label,
  disabled,
  onClick,
}: {
  icon: typeof IconCopy
  label: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <Button
      variant="subtle"
      color="chatbox-secondary"
      size="compact-xs"
      fw={400}
      fz={12}
      leftSection={<ScalableIcon icon={icon} size={14} strokeWidth={ICON_STROKE_WIDTH} />}
      disabled={disabled}
      onClick={onClick}
    >
      {label}
    </Button>
  )
}
