import { canResumeImageGeneration } from '@chatbox/core/application/image-generation'
import { Box, Button, Flex, Stack, Text, Transition } from '@mantine/core'
import type { ImageGeneration } from '@shared/types'
import { useTranslation } from 'react-i18next'
import errorNoticeClasses from '@/components/common/ErrorNotice.module.css'
import imageFailurePlaceholder from '@/static/images/errors/img-fail-placeholder.png'
import { DinoDash } from './DinoDash'
import { GeneratedImagesGallery } from './GeneratedImagesGallery'
import { ImageGenerationErrorTips } from './ImageGenerationErrorTips'
import { PromptDisplay } from './PromptDisplay'
import { LoadingShimmer } from './Shimmer'

export interface ConversationTimelineProps {
  records: ImageGeneration[]
  generating: boolean
  getModelDisplayName: (record: ImageGeneration) => string
  onUseAsReference: (key: string, recordId: string) => void
  onReport: (record: ImageGeneration) => void
  onResume: (recordId: string) => void
  onRetry: (recordId: string) => void
  onEditPrompt?: (record: ImageGeneration) => void
  onRegenerate?: (record: ImageGeneration) => void
  gameEnabled?: boolean
  startedRecordId?: string | null
  onLeaveGame?: () => void
}

export function ConversationTimeline({
  records,
  generating,
  getModelDisplayName,
  onUseAsReference,
  onReport,
  onResume,
  onRetry,
  onEditPrompt,
  onRegenerate,
  gameEnabled = false,
  startedRecordId,
  onLeaveGame,
}: ConversationTimelineProps) {
  const { t } = useTranslation()
  return (
    <Stack gap="xl" role="log" aria-label={t<string>('Image Creator')}>
      {records.map((record) => {
        const pending = record.status === 'pending' || record.status === 'generating'
        const waiting = pending && record.generatedImages.length === 0
        const gameRecord = gameEnabled && record.id === startedRecordId
        const showGame = gameRecord && record.status === 'generating' && waiting
        return (
          <Stack key={record.id} gap="md" data-record-id={record.id}>
            <Flex justify="flex-end">
              <Box maw="85%" px="md" py="sm" className="rounded-lg bg-[var(--chatbox-background-secondary)]">
                <Text size="xs" c="dimmed" mb={4}>
                  {t('You')}
                </Text>
                <PromptDisplay
                  prompt={record.prompt}
                  modelDisplayName={getModelDisplayName(record)}
                  referenceImageCount={record.referenceImages.length}
                  aspectRatio={record.aspectRatio}
                  onRegenerate={record.status === 'done' && onRegenerate ? () => onRegenerate(record) : undefined}
                  disabled={generating}
                />
              </Box>
            </Flex>
            <Stack gap="sm">
              {record.status === 'error' && record.generatedImages.length === 0 && (
                <div className={errorNoticeClasses.placeholder}>
                  <img src={imageFailurePlaceholder} alt="" />
                </div>
              )}
              <div className="grid empty:hidden [&>*]:self-start [&>*]:[grid-area:1/1]">
                {record.generatedImages.length > 0 && (
                  <GeneratedImagesGallery
                    images={record.generatedImages}
                    thumbnails={record.generatedImageThumbnails}
                    onUseAsReference={(key) => onUseAsReference(key, record.id)}
                    onReport={() => onReport(record)}
                  />
                )}
                {gameRecord && (
                  <Transition mounted={showGame} transition="fade" duration={300}>
                    {(styles) => <DinoDash style={styles} waiting={showGame} onLeaveWithFocus={onLeaveGame} />}
                  </Transition>
                )}
                {waiting && !showGame && <LoadingShimmer />}
              </div>
              {pending && record.taskId && !generating && (
                <Flex>
                  <Button variant="light" onClick={() => onResume(record.id)}>
                    {t('Resume Generation')}
                  </Button>
                </Flex>
              )}
              {record.status === 'error' && (
                <ImageGenerationErrorTips
                  record={record}
                  onRetry={() => onRetry(record.id)}
                  onEdit={onEditPrompt ? () => onEditPrompt(record) : undefined}
                  onResume={canResumeImageGeneration(record) ? () => onResume(record.id) : undefined}
                  isRetrying={generating}
                />
              )}
            </Stack>
          </Stack>
        )
      })}
    </Stack>
  )
}
