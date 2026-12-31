import { Alert, Badge, Box, Button, Group, Paper, SegmentedControl, Stack, Text, TextInput } from '@mantine/core'
import type { KnowledgeBaseMatchSource, KnowledgeBaseSearchMode, KnowledgeBaseSearchResult } from '@shared/types'
import { IconAlertTriangle, IconFileText, IconSearch } from '@tabler/icons-react'
import type React from 'react'
import { useCallback, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import platform from '@/platform'

interface KnowledgeBaseSearchPlaygroundProps {
  knowledgeBaseId: number
  onSelectHit: (hit: KnowledgeBaseSearchResult, query?: string) => void
}

function formatHitPageRange(pageStart?: number, pageEnd?: number): string | undefined {
  if (pageStart === undefined) return undefined
  if (pageEnd !== undefined && pageEnd !== pageStart) return `p.${pageStart}-${pageEnd}`
  return `p.${pageStart}`
}

function getMatchSourceColor(source?: KnowledgeBaseMatchSource): string {
  switch (source) {
    case 'hybrid':
      return 'chatbox-brand'
    case 'keyword':
      return 'chatbox-success'
    case 'semantic':
      return 'chatbox-brand'
    default:
      return 'chatbox-gray'
  }
}

export const KnowledgeBaseSearchPlayground: React.FC<KnowledgeBaseSearchPlaygroundProps> = ({
  knowledgeBaseId,
  onSelectHit,
}) => {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const [submittedQuery, setSubmittedQuery] = useState('')
  const [mode, setMode] = useState<KnowledgeBaseSearchMode>('hybrid')
  const [loading, setLoading] = useState(false)
  const [hasSearched, setHasSearched] = useState(false)
  const [degradedToKeyword, setDegradedToKeyword] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [results, setResults] = useState<KnowledgeBaseSearchResult[]>([])
  const requestIdRef = useRef(0)

  const getMatchSourceLabel = useCallback(
    (source?: KnowledgeBaseMatchSource): string => {
      switch (source) {
        case 'hybrid':
          return t('Hybrid')
        case 'keyword':
          return t('Keyword')
        case 'semantic':
          return t('Semantic')
        default:
          return t('Match')
      }
    },
    [t]
  )

  const handleSearch = useCallback(
    async (overrideMode?: KnowledgeBaseSearchMode) => {
      const trimmed = query.trim()
      if (!trimmed) {
        requestIdRef.current += 1
        setSubmittedQuery('')
        setResults([])
        setHasSearched(false)
        setError(null)
        setDegradedToKeyword(false)
        setLoading(false)
        return
      }
      const activeMode = overrideMode ?? mode
      const currentRequestId = requestIdRef.current + 1
      requestIdRef.current = currentRequestId
      setSubmittedQuery(trimmed)
      setLoading(true)
      setError(null)
      try {
        const controller = platform.getKnowledgeBaseController()
        const response = await controller.searchMultiple([knowledgeBaseId], trimmed, {
          mode: activeMode,
          limit: 10,
        })
        if (requestIdRef.current !== currentRequestId) {
          return
        }
        setResults(response.results)
        setDegradedToKeyword(Boolean(response.degradedToKeyword))
        setHasSearched(true)
      } catch (err) {
        if (requestIdRef.current !== currentRequestId) {
          return
        }
        setResults([])
        setDegradedToKeyword(false)
        setHasSearched(true)
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        if (requestIdRef.current === currentRequestId) {
          setLoading(false)
        }
      }
    },
    [knowledgeBaseId, mode, query]
  )

  const handleModeChange = useCallback(
    (value: string) => {
      const nextMode = value as KnowledgeBaseSearchMode
      setMode(nextMode)
      if (query.trim() && hasSearched) {
        void handleSearch(nextMode)
      }
    },
    [handleSearch, hasSearched, query]
  )

  return (
    <Box
      p="sm"
      style={{
        borderBottom: '1px solid var(--chatbox-border-secondary-hover)',
        backgroundColor: 'var(--chatbox-background-primary)',
      }}
    >
      <Stack gap="xs">
        <Group gap="xs" align="center" wrap="nowrap">
          <TextInput
            size="xs"
            style={{ flex: 1 }}
            maxLength={1000}
            placeholder={t('Test a search query...') || ''}
            leftSection={<IconSearch size={14} />}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void handleSearch()
              }
            }}
          />
          <SegmentedControl
            size="xs"
            value={mode}
            onChange={handleModeChange}
            data={[
              { label: t('Hybrid'), value: 'hybrid' },
              { label: t('Semantic'), value: 'semantic' },
              { label: t('Keyword'), value: 'keyword' },
            ]}
          />
          <Button size="xs" loading={loading} onClick={() => void handleSearch()} disabled={!query.trim()}>
            {t('Search')}
          </Button>
        </Group>

        {degradedToKeyword && (
          <Alert variant="light" color="chatbox-warning" p="xs" icon={<IconAlertTriangle size={14} />}>
            <Text size="xs">{t('Semantic search is temporarily unavailable. Showing keyword search results.')}</Text>
          </Alert>
        )}

        {error && (
          <Alert variant="light" color="chatbox-error" p="xs">
            <Text size="xs">{error}</Text>
          </Alert>
        )}

        {hasSearched && !loading && !error && results.length === 0 && (
          <Text size="xs" c="dimmed" py={4}>
            {t('No matching results found.')}
          </Text>
        )}

        {results.length > 0 && (
          <Stack gap={6} mah={260} style={{ overflowY: 'auto' }}>
            {results.map((hit, index) => {
              const pageLabel = formatHitPageRange(hit.pageStart, hit.pageEnd)
              return (
                <Paper
                  key={`${hit.fileId}-${hit.chunkIndex}-${index}`}
                  role="button"
                  tabIndex={0}
                  withBorder
                  radius="sm"
                  p="xs"
                  style={{ cursor: 'pointer' }}
                  onClick={() => onSelectHit(hit, submittedQuery || undefined)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      onSelectHit(hit, submittedQuery || undefined)
                    }
                  }}
                >
                  <Stack gap={4}>
                    <Group justify="space-between" gap="xs" wrap="nowrap">
                      <Group gap={6} wrap="nowrap" style={{ minWidth: 0, flex: 1 }}>
                        <IconFileText size={14} className="shrink-0" color="var(--chatbox-tint-brand)" />
                        <Text size="xs" fw={600} lineClamp={1} style={{ minWidth: 0 }}>
                          {hit.filename}
                        </Text>
                        <Text size="xs" c="dimmed" className="shrink-0">
                          #{hit.chunkIndex}
                        </Text>
                        {pageLabel && (
                          <Text size="xs" c="dimmed" className="shrink-0">
                            {pageLabel}
                          </Text>
                        )}
                      </Group>
                      <Group gap={6} wrap="nowrap" className="shrink-0">
                        <Badge size="xs" variant="light" color={getMatchSourceColor(hit.matchSource)}>
                          {getMatchSourceLabel(hit.matchSource)}
                        </Badge>
                        <Text size="xs" c="dimmed">
                          {hit.score.toFixed(3)}
                        </Text>
                      </Group>
                    </Group>
                    {hit.sectionPath && (
                      <Text size="xs" c="dimmed" lineClamp={1}>
                        {hit.sectionPath}
                      </Text>
                    )}
                    <Text size="xs" lineClamp={3} style={{ whiteSpace: 'pre-wrap' }}>
                      {hit.matchedSnippet || hit.text}
                    </Text>
                  </Stack>
                </Paper>
              )
            })}
          </Stack>
        )}
      </Stack>
    </Box>
  )
}
