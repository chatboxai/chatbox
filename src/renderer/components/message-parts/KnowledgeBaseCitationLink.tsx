import { getKbPageRange, type KbCitationSnapshot } from '@chatbox/core/knowledge-base/citations'
import NiceModal from '@ebay/nice-modal-react'
import { TestId } from '@shared/automation/testids'
import { IconBook2 } from '@tabler/icons-react'
import type { TFunction } from 'i18next'
import type { FC, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

export function formatKbPageLabel(t: TFunction, pageStart?: number, pageEnd?: number): string | undefined {
  const range = getKbPageRange(pageStart, pageEnd)
  if (!range) return undefined
  return String(
    range.end
      ? t('Pages {{start}}-{{end}}', { start: range.start, end: range.end })
      : t('Page {{page}}', { page: range.start })
  )
}

export const KnowledgeBaseCitationLink: FC<{
  snapshot: KbCitationSnapshot
  children?: ReactNode
}> = ({ snapshot, children }) => {
  const { t } = useTranslation()
  const pageLabel = formatKbPageLabel(t, snapshot.pageStart, snapshot.pageEnd)
  const tooltipParts = [
    snapshot.kbName,
    snapshot.filename,
    `#${snapshot.chunkIndex}`,
    snapshot.sectionPath,
    pageLabel,
  ].filter(Boolean)

  const openModal = () => {
    void NiceModal.show('kb-citation-viewer', { snapshot })
  }

  return (
    <span
      role="button"
      tabIndex={0}
      data-testid={TestId.knowledgeBase.citationPill}
      title={tooltipParts.join(' · ')}
      className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-sm bg-chatbox-background-brand-secondary px-1.5 py-0.5 mx-0.5 align-[-2px] text-[0.85em] font-medium text-chatbox-tint-brand hover:opacity-80 transition-opacity"
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        openModal()
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        event.stopPropagation()
        openModal()
      }}
    >
      <IconBook2 size={12} className="shrink-0" color="var(--chatbox-tint-brand)" />
      <span className="truncate">{children ?? snapshot.filename}</span>
      <span className="shrink-0 text-[0.85em] opacity-75">#{snapshot.chunkIndex}</span>
    </span>
  )
}
