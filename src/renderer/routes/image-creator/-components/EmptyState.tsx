import { Flex, Text, UnstyledButton } from '@mantine/core'
import { IconArrowUpLeft } from '@tabler/icons-react'
import { useTranslation } from 'react-i18next'
import { ICON_STROKE_WIDTH } from '@/components/common/IconButton'
import { ScalableIcon } from '@/components/common/ScalableIcon'
import { AppTooltip as Tooltip } from '@/components/ui/tooltip'
import { useIsSmallScreen } from '@/hooks/useScreenChange'

export interface EmptyStateProps {
  onPromptSelect: (prompt: string) => void
}

/** Writing tips and example prompts; an example fills the input and never generates by itself. */
export function EmptyState({ onPromptSelect }: EmptyStateProps) {
  const { t } = useTranslation()
  const isSmallScreen = useIsSmallScreen()

  const quickPrompts = [
    t('A serene mountain landscape at sunset'),
    t('A futuristic city with flying cars'),
    t('A cozy coffee shop interior'),
    t('An abstract painting with vibrant colors'),
    t('A cute rabbit in Pixar animation style'),
  ]

  return (
    <Flex direction="column" align="center" justify="center" gap="xs" className="min-h-[60vh] text-center">
      <Text fz={20} fw={600} lh="28px" c="chatbox-primary">
        {t('Describe the scene you have in mind')}
      </Text>
      <Text fz={isSmallScreen ? 13 : 14} lh={isSmallScreen ? '20px' : '22px'} c="chatbox-secondary" maw={460}>
        {t('Include the subject, style, lighting and composition. You can also upload reference images.')}
      </Text>

      {isSmallScreen ? (
        // Touch screens have no hover tooltip, so the group heading says what an example does.
        <div className="mt-md w-full text-left">
          <Text fz={12} fw={600} lh="18px" c="chatbox-tertiary" mb={6}>
            {t('Examples · tap to fill the input')}
          </Text>
          <div className="divide-y divide-solid divide-x-0 divide-chatbox-background-gray-secondary overflow-hidden rounded-xl border border-solid border-chatbox-border-primary">
            {quickPrompts.map((promptText) => (
              <UnstyledButton
                key={promptText}
                onClick={() => onPromptSelect(promptText)}
                className="flex min-h-11 w-full items-center gap-2.5 px-3.5 py-2 text-left"
              >
                <ScalableIcon
                  icon={IconArrowUpLeft}
                  size={16}
                  strokeWidth={ICON_STROKE_WIDTH}
                  className="flex-none text-chatbox-tint-tertiary"
                />
                <Text fz={14} lh="20px" c="chatbox-primary">
                  {promptText}
                </Text>
              </UnstyledButton>
            ))}
          </div>
        </div>
      ) : (
        <Flex gap="xs" wrap="wrap" justify="center" maw={640} mt="md">
          {quickPrompts.map((promptText) => (
            <Tooltip key={promptText} label={t('Examples fill the input without generating an image.')} openDelay={400}>
              <UnstyledButton
                onClick={() => onPromptSelect(promptText)}
                className="flex max-w-full items-center gap-1.5 rounded-full border border-solid border-chatbox-border-primary bg-chatbox-background-primary px-3 py-1.5 transition-colors hover:bg-chatbox-background-secondary"
              >
                <ScalableIcon
                  icon={IconArrowUpLeft}
                  size={14}
                  strokeWidth={ICON_STROKE_WIDTH}
                  className="flex-none text-chatbox-tint-tertiary"
                />
                <Text size="sm" c="chatbox-primary" ta="left">
                  {promptText}
                </Text>
              </UnstyledButton>
            </Tooltip>
          ))}
        </Flex>
      )}
    </Flex>
  )
}
