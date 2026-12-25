import { Center, Code, Group, Loader, Paper, ScrollArea, Stack, Text } from '@mantine/core'
import type { KnowledgeBaseFile } from '@shared/types'
import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import platform from '@/platform'
import { Modal } from '../layout/Overlay'

interface FileChunk {
  fileId: number
  filename: string
  chunkIndex: number
  sectionPath?: string
  pageStart?: number
  pageEnd?: number
  text: string
}

interface ChunksPreviewModalProps {
  opened: boolean
  onClose: () => void
  file: KnowledgeBaseFile | null
  knowledgeBaseId?: number
  initialChunkIndex?: number
  maxChunks?: number
}

const ChunksPreviewModal: React.FC<ChunksPreviewModalProps> = ({
  opened,
  onClose,
  file,
  knowledgeBaseId,
  initialChunkIndex,
  maxChunks = 5,
}) => {
  const { t } = useTranslation()
  const [chunks, setChunks] = useState<FileChunk[]>([])
  const [loading, setLoading] = useState(false)

  const knowledgeBaseController = React.useMemo(() => {
    return platform.getKnowledgeBaseController()
  }, [])

  // Load chunks when modal opens and file is selected
  useEffect(() => {
    if (!opened || !file || !knowledgeBaseId) {
      setChunks([])
      return
    }

    let cancelled = false

    const loadChunks = async () => {
      setLoading(true)
      setChunks([])

      try {
        const availableCount = file.block_count ?? file.chunk_count ?? 0
        const startIndex = initialChunkIndex !== undefined ? Math.max(0, initialChunkIndex - 1) : 0
        const count =
          availableCount > 0
            ? Math.min(maxChunks, Math.max(0, availableCount - startIndex))
            : initialChunkIndex !== undefined
              ? maxChunks
              : 0
        if (count === 0) {
          return
        }
        const chunkIndices = Array.from({ length: count }, (_, offset) => ({
          fileId: file.id,
          chunkIndex: startIndex + offset,
        }))

        const chunksData = await knowledgeBaseController.readFileChunks(knowledgeBaseId, chunkIndices)
        if (!cancelled) {
          setChunks(chunksData)
        }
      } catch (error) {
        if (!cancelled) {
          console.error('Failed to load chunks preview:', error)
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    }

    void loadChunks()
    return () => {
      cancelled = true
    }
  }, [opened, file, knowledgeBaseId, initialChunkIndex, maxChunks, knowledgeBaseController])

  return (
    <Modal opened={opened} onClose={onClose} title={t('File Chunks Preview')} size="lg" centered>
      {file && (
        <Stack gap="md">
          <Group gap="xs">
            <Text fw={500}>{file.filename}</Text>
            <Text size="sm" c="dimmed">
              {initialChunkIndex !== undefined
                ? `(#${initialChunkIndex})`
                : `(${t('Showing first {{count}} chunks', { count: maxChunks })})`}
            </Text>
          </Group>

          {loading ? (
            <Center py="xl">
              <Group gap="xs">
                <Loader size="sm" />
                <Text size="sm" c="dimmed">
                  {t('Loading chunks...')}
                </Text>
              </Group>
            </Center>
          ) : chunks.length > 0 ? (
            <ScrollArea h={400}>
              <Stack gap="sm">
                {chunks.map((chunk) => (
                  <ChunkCard
                    key={`${chunk.fileId}-${chunk.chunkIndex}`}
                    chunk={chunk}
                    highlighted={initialChunkIndex !== undefined && chunk.chunkIndex === initialChunkIndex}
                  />
                ))}
              </Stack>
            </ScrollArea>
          ) : (
            <Center py="xl">
              <Text size="sm" c="dimmed">
                {t(
                  'No chunks available. Try converting the file to a text format before adding it to the knowledge base.'
                )}
              </Text>
            </Center>
          )}
        </Stack>
      )}
    </Modal>
  )
}

interface ChunkCardProps {
  chunk: FileChunk
  highlighted?: boolean
}

const ChunkCard: React.FC<ChunkCardProps> = ({ chunk, highlighted }) => {
  const { t } = useTranslation()
  const pageLabel =
    chunk.pageStart !== undefined
      ? chunk.pageEnd !== undefined && chunk.pageEnd !== chunk.pageStart
        ? `Pages ${chunk.pageStart}-${chunk.pageEnd}`
        : `Page ${chunk.pageStart}`
      : undefined

  return (
    <Paper withBorder p="md" style={highlighted ? { borderColor: 'var(--chatbox-border-brand)' } : undefined}>
      <Stack gap="xs">
        <Group justify="space-between">
          <Group gap="xs">
            <Text fw={500} size="sm">
              {t('Chunk')} {chunk.chunkIndex}
            </Text>
            {pageLabel && (
              <Text size="xs" c="dimmed">
                {pageLabel}
              </Text>
            )}
          </Group>
          <Text size="xs" c="dimmed">
            {chunk.text.length} {t('characters')}
          </Text>
        </Group>
        {chunk.sectionPath && (
          <Text size="xs" c="dimmed">
            {chunk.sectionPath}
          </Text>
        )}
        <Code
          block
          style={{
            whiteSpace: 'pre-wrap',
            fontSize: '12px',
            maxHeight: '220px',
            overflow: 'auto',
          }}
        >
          {highlighted || chunk.text.length <= 500 ? chunk.text : `${chunk.text.substring(0, 500)}...`}
        </Code>
      </Stack>
    </Paper>
  )
}

export default ChunksPreviewModal
