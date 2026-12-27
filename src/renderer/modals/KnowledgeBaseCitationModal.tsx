import type { KbCitationSnapshot } from '@chatbox/core/knowledge-base/citations'
import { kbSearchTerms } from '@chatbox/core/search/search-terms'
import NiceModal, { useModal } from '@ebay/nice-modal-react'
import { Alert, Badge, Button, Center, Group, Loader, Paper, ScrollArea, Select, Stack, Text } from '@mantine/core'
import type { KnowledgeBaseFileOutline } from '@shared/types'
import {
  IconAlertTriangle,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconCopy,
  IconExternalLink,
  IconFileText,
  IconInfoCircle,
} from '@tabler/icons-react'
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AdaptiveModal } from '@/components/common/AdaptiveModal'
import { ScalableIcon } from '@/components/common/ScalableIcon'
import { formatKbPageLabel } from '@/components/message-parts/KnowledgeBaseCitationLink'
import { useCopied } from '@/hooks/useCopied'
import platform from '@/platform'
import * as toastActions from '@/stores/toastActions'

interface LiveChunk {
  fileId: number
  filename: string
  chunkIndex: number
  sectionPath?: string
  pageStart?: number
  pageEnd?: number
  text: string
}

export interface KnowledgeBaseCitationModalProps {
  snapshot: KbCitationSnapshot
}

type FileLiveStatus = 'loading' | 'live' | 'modified' | 'deleted' | 'unavailable'

const CJK_CHAR_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function buildHighlightNodes(text: string, matchedSnippet?: string, query?: string): ReactNode {
  if (!text) return text

  const snippetClean = matchedSnippet?.replace(/^\.\.\.|\.\.\.$/g, '').trim()
  if (snippetClean && snippetClean.length >= 4 && snippetClean.length < text.trim().length * 0.92) {
    const snippetMatch = new RegExp(escapeRegExp(snippetClean), 'i').exec(text)
    if (snippetMatch && snippetMatch.index !== undefined) {
      const startIndex = snippetMatch.index
      const endIndex = startIndex + snippetMatch[0].length
      return (
        <>
          {text.slice(0, startIndex)}
          <mark
            style={{
              backgroundColor: 'var(--chatbox-background-brand-secondary)',
              color: 'var(--chatbox-tint-primary)',
              borderRadius: '3px',
              padding: '0 2px',
            }}
          >
            {text.slice(startIndex, endIndex)}
          </mark>
          {text.slice(endIndex)}
        </>
      )
    }
  }

  const rawTerms = query ? kbSearchTerms(query) : []
  const expandedTerms: string[] = []
  for (const term of rawTerms) {
    if (term === 'cplusplus' || term === 'cpp') {
      expandedTerms.push('c++', term)
    } else if (term === 'csharp') {
      expandedTerms.push('c#', term)
    } else if (term === 'fsharp') {
      expandedTerms.push('f#', term)
    } else {
      expandedTerms.push(term)
    }
  }
  const uniqueTerms = [...new Set(expandedTerms.filter((term) => term.length >= 2 || CJK_CHAR_RE.test(term)))]
    .sort((a, b) => b.length - a.length)
    .slice(0, 10)
  if (uniqueTerms.length === 0) return text

  const pattern = new RegExp(`(${uniqueTerms.map(escapeRegExp).join('|')})`, 'gi')
  const segments = text.split(pattern)
  if (segments.length <= 1) return text

  return segments.map((segment, index) => {
    if (index % 2 === 1) {
      return (
        <mark
          key={index}
          style={{
            backgroundColor: 'var(--chatbox-background-brand-secondary)',
            color: 'var(--chatbox-tint-primary)',
            borderRadius: '3px',
            padding: '0 2px',
          }}
        >
          {segment}
        </mark>
      )
    }
    return segment
  })
}

function isSameChunkContent(liveText: string, snapshotText: string): boolean {
  const normalizedLive = liveText.trim()
  const normalizedSnapshot = snapshotText.trim()
  if (!normalizedSnapshot) return true
  if (normalizedLive === normalizedSnapshot) return true
  if (normalizedLive.startsWith(normalizedSnapshot)) return true
  return false
}

const KnowledgeBaseCitationModal = NiceModal.create(({ snapshot }: KnowledgeBaseCitationModalProps) => {
  const modal = useModal()
  const { t } = useTranslation()
  const [activeChunkIndex, setActiveChunkIndex] = useState(snapshot.chunkIndex)
  const [liveChunks, setLiveChunks] = useState<Map<number, LiveChunk>>(() => new Map())
  const [totalBlocks, setTotalBlocks] = useState<number | null>(null)
  const [outline, setOutline] = useState<KnowledgeBaseFileOutline | null>(null)
  const [fileStatus, setFileStatus] = useState<FileLiveStatus>(() =>
    snapshot.kbId !== undefined ? 'loading' : 'unavailable'
  )
  const [showSavedSnapshot, setShowSavedSnapshot] = useState(false)
  const [loadingNeighbor, setLoadingNeighbor] = useState(false)
  const [openingSource, setOpeningSource] = useState(false)

  const requestEpochRef = useRef(0)
  const loadedIndicesRef = useRef<Set<number>>(new Set())
  const inFlightIndicesRef = useRef<Set<number>>(new Set())
  const inFlightCountRef = useRef(0)

  useEffect(() => {
    requestEpochRef.current += 1
    const epoch = requestEpochRef.current
    loadedIndicesRef.current = new Set()
    inFlightIndicesRef.current = new Set()
    inFlightCountRef.current = 0
    setActiveChunkIndex(snapshot.chunkIndex)
    setLiveChunks(new Map())
    setTotalBlocks(null)
    setOutline(null)
    setShowSavedSnapshot(false)
    setLoadingNeighbor(false)
    setOpeningSource(false)

    if (!modal.visible || snapshot.kbId === undefined) {
      setFileStatus(snapshot.kbId !== undefined ? 'loading' : 'unavailable')
      return
    }

    setFileStatus('loading')
    const kbId = snapshot.kbId

    const hydrateInitial = async () => {
      try {
        const controller = platform.getKnowledgeBaseController()
        const neighborIndices = [snapshot.chunkIndex - 1, snapshot.chunkIndex, snapshot.chunkIndex + 1].filter(
          (idx) => idx >= 0
        )
        const [metas, chunks, fileOutline] = await Promise.all([
          controller.getFilesMeta(kbId, [snapshot.fileId]),
          controller.readFileChunks(
            kbId,
            neighborIndices.map((chunkIndex) => ({ fileId: snapshot.fileId, chunkIndex }))
          ),
          controller.getFileOutline(kbId, snapshot.fileId).catch(() => null),
        ])
        if (requestEpochRef.current !== epoch) return

        const meta = metas[0]
        const nextMap = new Map<number, LiveChunk>()
        for (const chunk of chunks) {
          nextMap.set(chunk.chunkIndex, chunk)
          loadedIndicesRef.current.add(chunk.chunkIndex)
        }
        setLiveChunks(nextMap)
        if (fileOutline) {
          setOutline(fileOutline)
        }
        const computedTotal = Math.max(meta?.readableBlocks ?? 0, meta?.chunkCount ?? 0, fileOutline?.totalBlocks ?? 0)
        setTotalBlocks(computedTotal > 0 ? computedTotal : null)

        const liveTarget = nextMap.get(snapshot.chunkIndex)
        if (!meta || !liveTarget) {
          setFileStatus('deleted')
          setShowSavedSnapshot(true)
          return
        }
        if (!isSameChunkContent(liveTarget.text, snapshot.text)) {
          setFileStatus('modified')
          setShowSavedSnapshot(true)
          return
        }
        setFileStatus('live')
      } catch {
        if (requestEpochRef.current === epoch) {
          setFileStatus('unavailable')
        }
      }
    }

    void hydrateInitial()
  }, [modal.visible, snapshot.kbId, snapshot.fileId, snapshot.chunkIndex, snapshot.text])

  const loadAroundIndex = useCallback(
    async (targetIndex: number) => {
      if (snapshot.kbId === undefined || (fileStatus !== 'live' && fileStatus !== 'modified')) {
        return
      }
      const candidates = [targetIndex - 1, targetIndex, targetIndex + 1].filter(
        (idx) =>
          idx >= 0 &&
          (totalBlocks === null || idx < totalBlocks) &&
          !loadedIndicesRef.current.has(idx) &&
          !inFlightIndicesRef.current.has(idx)
      )
      if (candidates.length === 0) return

      const epoch = requestEpochRef.current
      for (const idx of candidates) {
        inFlightIndicesRef.current.add(idx)
      }
      inFlightCountRef.current += 1
      setLoadingNeighbor(true)
      try {
        const controller = platform.getKnowledgeBaseController()
        const fetched = await controller.readFileChunks(
          snapshot.kbId,
          candidates.map((chunkIndex) => ({ fileId: snapshot.fileId, chunkIndex }))
        )
        if (requestEpochRef.current !== epoch) return
        for (const idx of candidates) {
          loadedIndicesRef.current.add(idx)
        }
        if (fetched.length > 0) {
          setLiveChunks((prev) => {
            const next = new Map(prev)
            for (const chunk of fetched) {
              next.set(chunk.chunkIndex, chunk)
            }
            return next
          })
        }
      } catch {
        if (requestEpochRef.current === epoch) {
          toastActions.add(t('Failed to load adjacent chunks.'), 2500)
        }
      } finally {
        if (requestEpochRef.current === epoch) {
          for (const idx of candidates) {
            inFlightIndicesRef.current.delete(idx)
          }
          inFlightCountRef.current = Math.max(0, inFlightCountRef.current - 1)
          setLoadingNeighbor(inFlightCountRef.current > 0)
        }
      }
    },
    [fileStatus, snapshot.fileId, snapshot.kbId, t, totalBlocks]
  )

  const handleNavigate = useCallback(
    (nextIndex: number) => {
      if (nextIndex < 0) return
      if (totalBlocks !== null && nextIndex >= totalBlocks) return
      setActiveChunkIndex(nextIndex)
      setShowSavedSnapshot(false)
      void loadAroundIndex(nextIndex)
    },
    [loadAroundIndex, totalBlocks]
  )

  const isViewingOriginalChunk = activeChunkIndex === snapshot.chunkIndex
  const activeLiveChunk = liveChunks.get(activeChunkIndex)
  const useSavedContent = isViewingOriginalChunk && (showSavedSnapshot || !activeLiveChunk)

  const displayedText = isViewingOriginalChunk
    ? useSavedContent
      ? snapshot.text
      : (activeLiveChunk?.text ?? snapshot.text)
    : (activeLiveChunk?.text ?? '')
  const displayedSectionPath = useSavedContent
    ? snapshot.sectionPath
    : (activeLiveChunk?.sectionPath ?? (isViewingOriginalChunk ? snapshot.sectionPath : undefined))
  const displayedPageRange = useSavedContent
    ? formatKbPageLabel(t, snapshot.pageStart, snapshot.pageEnd)
    : formatKbPageLabel(
        t,
        activeLiveChunk?.pageStart ?? (isViewingOriginalChunk ? snapshot.pageStart : undefined),
        activeLiveChunk?.pageEnd ?? (isViewingOriginalChunk ? snapshot.pageEnd : undefined)
      )

  const previousChunk = activeChunkIndex > 0 ? liveChunks.get(activeChunkIndex - 1) : undefined
  const nextChunk = liveChunks.get(activeChunkIndex + 1)

  const highlightedBody = useMemo(
    () =>
      isViewingOriginalChunk
        ? buildHighlightNodes(displayedText, snapshot.matchedSnippet, snapshot.query)
        : displayedText,
    [displayedText, isViewingOriginalChunk, snapshot.matchedSnippet, snapshot.query]
  )

  const outlineOptions = useMemo(() => {
    if (!outline || outline.sections.length === 0) return []
    return outline.sections.map((section, index) => ({
      value: `${section.startBlock}:${index}`,
      label: `${section.sectionPath} (#${section.startBlock})`,
    }))
  }, [outline])

  const selectedOutlineValue = useMemo(() => {
    if (!outline || outline.sections.length === 0) return null
    const matchedIndex = outline.sections.findIndex(
      (section) => activeChunkIndex >= section.startBlock && activeChunkIndex <= section.endBlock
    )
    if (matchedIndex === -1) return null
    return `${outline.sections[matchedIndex].startBlock}:${matchedIndex}`
  }, [activeChunkIndex, outline])

  const { copied, copy: onCopy } = useCopied(displayedText)

  const handleOpenOriginalFile = useCallback(async () => {
    if (snapshot.kbId === undefined || openingSource) return
    const epoch = requestEpochRef.current
    setOpeningSource(true)
    try {
      const controller = platform.getKnowledgeBaseController()
      const result = await controller.openFileSource(snapshot.kbId, snapshot.fileId)
      if (requestEpochRef.current !== epoch) return
      if (!result.success) {
        if (result.reason === 'missing' || result.reason === 'not-found') {
          toastActions.add(t('Original file could not be found on disk.'), 3000)
        } else {
          toastActions.add(result.error || t('Failed to open original file.'), 3000)
        }
      }
    } catch {
      if (requestEpochRef.current === epoch) {
        toastActions.add(t('Failed to open original file.'), 3000)
      }
    } finally {
      if (requestEpochRef.current === epoch) {
        setOpeningSource(false)
      }
    }
  }, [openingSource, snapshot.fileId, snapshot.kbId, t])

  const onClose = () => {
    modal.resolve()
    modal.hide()
  }

  const canNavigate = snapshot.kbId !== undefined && (fileStatus === 'live' || fileStatus === 'modified')
  const canGoPrev = canNavigate && activeChunkIndex > 0
  const canGoNext = canNavigate && (totalBlocks === null ? Boolean(nextChunk) : activeChunkIndex + 1 < totalBlocks)

  const matchSourceLabel =
    snapshot.matchSource === 'hybrid'
      ? t('Hybrid')
      : snapshot.matchSource === 'keyword'
        ? t('Keyword')
        : snapshot.matchSource === 'semantic'
          ? t('Semantic')
          : undefined

  return (
    <AdaptiveModal
      opened={modal.visible}
      onClose={onClose}
      size="lg"
      centered
      title={
        <Group gap="xs" wrap="nowrap">
          <IconFileText size={18} color="var(--chatbox-tint-brand)" className="shrink-0" />
          <Text fw={600} size="sm" lineClamp={1}>
            {snapshot.filename}
          </Text>
        </Group>
      }
    >
      <Stack gap="sm">
        <Group justify="space-between" gap="xs" wrap="wrap">
          <Group gap={6} wrap="wrap">
            {snapshot.kbName && (
              <Badge size="xs" variant="light" color="chatbox-brand">
                {snapshot.kbName}
              </Badge>
            )}
            <Badge size="xs" variant="outline" color="chatbox-gray">
              #{activeChunkIndex}
              {totalBlocks !== null ? ` (${activeChunkIndex + 1}/${totalBlocks})` : ''}
            </Badge>
            {displayedPageRange && (
              <Badge size="xs" variant="light" color="chatbox-gray">
                {displayedPageRange}
              </Badge>
            )}
            {isViewingOriginalChunk && matchSourceLabel && (
              <Badge
                size="xs"
                variant="light"
                color={snapshot.matchSource === 'keyword' ? 'chatbox-success' : 'chatbox-brand'}
              >
                {matchSourceLabel}
              </Badge>
            )}
          </Group>

          {canNavigate && (
            <Group gap={6} wrap="nowrap">
              {loadingNeighbor && <Loader size={12} />}
              <Button
                size="compact-xs"
                variant="subtle"
                disabled={!canGoPrev}
                leftSection={<IconChevronLeft size={14} />}
                onClick={() => handleNavigate(activeChunkIndex - 1)}
              >
                {t('Previous')}
              </Button>
              <Button
                size="compact-xs"
                variant="subtle"
                disabled={!canGoNext}
                rightSection={<IconChevronRight size={14} />}
                onClick={() => handleNavigate(activeChunkIndex + 1)}
              >
                {t('Next')}
              </Button>
            </Group>
          )}
        </Group>

        {displayedSectionPath && (
          <Text size="xs" c="chatbox-secondary" lineClamp={2}>
            {displayedSectionPath}
          </Text>
        )}

        {canNavigate && outlineOptions.length > 0 && (
          <Select
            size="xs"
            searchable
            placeholder={t('Jump to section...') || ''}
            value={selectedOutlineValue}
            data={outlineOptions}
            onChange={(value) => {
              if (!value) return
              const blockIndex = Number(value.split(':')[0])
              if (Number.isInteger(blockIndex) && blockIndex >= 0) {
                handleNavigate(blockIndex)
              }
            }}
          />
        )}

        {fileStatus === 'deleted' && (
          <Alert variant="light" color="chatbox-warning" p="xs" icon={<IconAlertTriangle size={14} />}>
            <Text size="xs">{t('Source document has been deleted or re-indexed; showing the saved excerpt.')}</Text>
          </Alert>
        )}

        {fileStatus === 'modified' && isViewingOriginalChunk && (
          <Alert variant="light" color="chatbox-brand" p="xs" icon={<IconInfoCircle size={14} />}>
            <Group justify="space-between" gap="xs" wrap="nowrap">
              <Text size="xs">
                {showSavedSnapshot
                  ? t('Source document has changed since this reply; showing the saved excerpt.')
                  : t('Showing the latest indexed content of this chunk.')}
              </Text>
              <Button size="compact-xs" variant="subtle" onClick={() => setShowSavedSnapshot((prev) => !prev)}>
                {showSavedSnapshot ? t('View current') : t('View saved excerpt')}
              </Button>
            </Group>
          </Alert>
        )}

        <ScrollArea.Autosize mah="52vh" type="auto">
          <Stack gap="xs">
            {canNavigate && previousChunk && (
              <Paper
                withBorder
                p="xs"
                radius="sm"
                role="button"
                tabIndex={0}
                className="cursor-pointer opacity-75 hover:opacity-100 transition-opacity"
                onClick={() => handleNavigate(previousChunk.chunkIndex)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return
                  event.preventDefault()
                  handleNavigate(previousChunk.chunkIndex)
                }}
              >
                <Text size="11px" c="chatbox-tertiary" fw={500} mb={2}>
                  {t('Previous chunk')} (#{previousChunk.chunkIndex})
                </Text>
                <Text size="xs" c="chatbox-secondary" lineClamp={2} style={{ whiteSpace: 'pre-wrap' }}>
                  {previousChunk.text}
                </Text>
              </Paper>
            )}

            <Paper
              withBorder
              p="sm"
              radius="md"
              style={{
                backgroundColor: 'var(--chatbox-background-secondary)',
                borderColor: isViewingOriginalChunk ? 'var(--chatbox-border-brand)' : undefined,
              }}
            >
              {!isViewingOriginalChunk && !activeLiveChunk && loadingNeighbor ? (
                <Center py="md">
                  <Loader size="sm" />
                </Center>
              ) : (
                <Text
                  size="sm"
                  style={{
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    lineHeight: 1.65,
                  }}
                >
                  {highlightedBody || t('No content available')}
                </Text>
              )}
            </Paper>

            {canNavigate && nextChunk && (
              <Paper
                withBorder
                p="xs"
                radius="sm"
                role="button"
                tabIndex={0}
                className="cursor-pointer opacity-75 hover:opacity-100 transition-opacity"
                onClick={() => handleNavigate(nextChunk.chunkIndex)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return
                  event.preventDefault()
                  handleNavigate(nextChunk.chunkIndex)
                }}
              >
                <Text size="11px" c="chatbox-tertiary" fw={500} mb={2}>
                  {t('Next chunk')} (#{nextChunk.chunkIndex})
                </Text>
                <Text size="xs" c="chatbox-secondary" lineClamp={2} style={{ whiteSpace: 'pre-wrap' }}>
                  {nextChunk.text}
                </Text>
              </Paper>
            )}
          </Stack>
        </ScrollArea.Autosize>

        <AdaptiveModal.Actions>
          {canNavigate && (
            <Button
              variant="subtle"
              loading={openingSource}
              leftSection={<ScalableIcon size={15} icon={IconExternalLink} />}
              onClick={() => void handleOpenOriginalFile()}
            >
              {t('Open original file')}
            </Button>
          )}
          <Button
            onClick={onCopy}
            variant="light"
            disabled={!displayedText}
            leftSection={<ScalableIcon size={15} icon={copied ? IconCheck : IconCopy} />}
          >
            {t('Copy')}
          </Button>
          <AdaptiveModal.CloseButton onClick={onClose} />
        </AdaptiveModal.Actions>
      </Stack>
    </AdaptiveModal>
  )
})

export default KnowledgeBaseCitationModal
