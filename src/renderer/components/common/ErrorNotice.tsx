import { ActionIcon, Loader, Text } from '@mantine/core'
import { IconChevronDown, IconChevronRight, type IconProps } from '@tabler/icons-react'
import clsx from 'clsx'
import { type ElementType, type ReactNode, type RefAttributes, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import errorIcon from '@/static/images/errors/err-icon-red.png'
import infoIcon from '@/static/images/errors/info-icon-red.png'
import classes from './ErrorNotice.module.css'

/**
 * Shared error layout for chat replies and image results: icon, optional title in the body color,
 * one line of explanation, recovery actions as brand text buttons, and details folded by default.
 */
export function ErrorNotice({
  children,
  icon = 'info',
  title,
  testId,
}: {
  children: ReactNode
  icon?: 'info' | 'error'
  /** Conclusion in the body color; red is reserved for the icon. */
  title?: ReactNode
  testId?: string
}) {
  return (
    <div role="alert" data-testid={testId} className={classes.notice}>
      <img className={classes.icon} src={icon === 'error' ? errorIcon : infoIcon} alt="" />
      <div className={classes.content}>
        {title && (
          <Text fw={600} fz={14} lh="20px" c="chatbox-primary">
            {title}
          </Text>
        )}
        {children}
      </div>
    </div>
  )
}

/** Row holding the recovery actions of an error notice. */
export function ErrorNoticeActions({ children }: { children: ReactNode }) {
  return <div className={classes.actionRow}>{children}</div>
}

/**
 * A recovery action: a text button with a trailing icon. `brand` is the primary action; a second
 * action uses `secondary`. Error notices never use filled buttons.
 */
export function ErrorNoticeAction({
  children,
  icon: Icon,
  tone = 'brand',
  loading,
  disabled,
  testId,
  onClick,
}: {
  children: ReactNode
  icon?: ElementType<IconProps & RefAttributes<SVGSVGElement>>
  tone?: 'brand' | 'secondary'
  loading?: boolean
  disabled?: boolean
  testId?: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      className={clsx(classes.retry, tone === 'secondary' && classes.retrySecondary)}
      disabled={disabled || loading}
      data-testid={testId}
      onClick={onClick}
    >
      {children}
      {loading ? <Loader size={14} /> : Icon && <Icon size={14} />}
    </button>
  )
}

const COLLAPSED_MAX_CHARS = 80

/** One-line preview: whitespace runs, including line breaks in JSON bodies, collapse to single spaces. */
function flattenedPreview(text: string) {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > COLLAPSED_MAX_CHARS ? `${flat.slice(0, COLLAPSED_MAX_CHARS)}…` : flat
}

/**
 * Raw details (provider response, request identifiers) in a gray block, shown as one line until the
 * user expands it. The toggle appears whenever that line hides something: a shortened preview, or
 * text wider than the block. `actions` sit at the end of the block, such as copy and translate.
 */
export function ErrorNoticeDetails({
  text,
  summary,
  actions,
  expanded: controlledExpanded,
  onExpandedChange,
}: {
  text: string
  /** Folded line; defaults to a flattened preview of the text. */
  summary?: string
  actions?: ReactNode
  expanded?: boolean
  onExpandedChange?: (expanded: boolean) => void
}) {
  const { t } = useTranslation()
  const [localExpanded, setLocalExpanded] = useState(false)
  const expanded = controlledExpanded ?? localExpanded
  const setExpanded = onExpandedChange ?? setLocalExpanded
  const folded = summary ?? flattenedPreview(text)
  const textRef = useRef<HTMLDivElement>(null)
  const [overflowing, setOverflowing] = useState(false)

  // biome-ignore lint/correctness/useExhaustiveDependencies: new text can overflow without resizing the block, so it is measured again.
  useLayoutEffect(() => {
    const element = textRef.current
    if (!element || expanded) return
    const measure = () => setOverflowing(element.scrollWidth > element.clientWidth)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [expanded, folded])

  const collapsible = expanded || folded !== text || overflowing
  const isFolded = !expanded

  return (
    <div className={clsx(classes.details, isFolded && classes.detailsFolded)}>
      {collapsible && (
        <ActionIcon
          variant="transparent"
          size={16}
          color="chatbox-gray"
          className={classes.collapse}
          aria-label={expanded ? t('Show less') : t('Show more')}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
        </ActionIcon>
      )}
      <div ref={textRef} className={clsx(classes.detailText, isFolded && classes.detailTextFolded)}>
        {isFolded ? folded : text}
      </div>
      {actions && <div className={classes.actions}>{actions}</div>}
    </div>
  )
}
