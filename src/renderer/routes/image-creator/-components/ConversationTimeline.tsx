import { Box, Button, Flex, Stack, Text } from '@mantine/core'
import type { ImageGeneration } from '@shared/types'
import { useTranslation } from 'react-i18next'
import { GeneratedImagesGallery } from './GeneratedImagesGallery'
import { ImageGenerationErrorTips } from './ImageGenerationErrorTips'
import { LoadingShimmer } from './Shimmer'

export interface ConversationTimelineProps {
  records: ImageGeneration[]
  generating: boolean
  getModelDisplayName: (record: ImageGeneration) => string
  onUseAsReference: (key: string, recordId: string) => void
  onReport: (record: ImageGeneration) => void
  onResume: (recordId: string) => void
  onRetry: (recordId: string) => void
}

export function ConversationTimeline({
  records,
  generating,
  getModelDisplayName,
  onUseAsReference,
  onReport,
  onResume,
  onRetry,
}: ConversationTimelineProps) {
  const { t } = useTranslation()
  return (
    <Stack gap="xl" role="log" aria-label={t<string>('Image Creator')}>
      {records.map((record) => (
        <Stack key={record.id} gap="md" data-record-id={record.id}>
          <Flex justify="flex-end">
            <Box maw="85%" px="md" py="sm" className="rounded-lg bg-[var(--chatbox-background-secondary)]">
              <Text size="xs" c="dimmed" mb={4}>
                {t('You')}
              </Text>
              <Text size="sm" className="whitespace-pre-wrap break-words">
                {record.prompt}
              </Text>
            </Box>
          </Flex>
          <Stack gap="sm">
            <Text size="xs" c="dimmed">
              {getModelDisplayName(record)}
            </Text>
            {(record.status === 'pending' || record.status === 'generating') && record.generatedImages.length === 0 && (
              <LoadingShimmer />
            )}
            {record.generatedImages.length > 0 && (
              <GeneratedImagesGallery
                images={record.generatedImages}
                thumbnails={record.generatedImageThumbnails}
                onUseAsReference={(key) => onUseAsReference(key, record.id)}
                onReport={() => onReport(record)}
              />
            )}
            {record.status !== 'done' && record.taskId && !generating && (
              <Flex>
                <Button variant="light" onClick={() => onResume(record.id)}>
                  {t('Resume Generation')}
                </Button>
              </Flex>
            )}
            {record.status === 'error' && (
              <ImageGenerationErrorTips record={record} onRetry={() => onRetry(record.id)} isRetrying={generating} />
            )}
          </Stack>
        </Stack>
      ))}
    </Stack>
  )
}
