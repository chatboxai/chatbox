import { Text } from '@mantine/core'
import clsx from 'clsx'
import { type ReactNode, type Ref, useId } from 'react'
import { useTranslation } from 'react-i18next'
import type { ServiceLocation } from '@/packages/local-models/services'

export type PillTone = 'success' | 'brand' | 'warning' | 'error' | 'neutral'

const PILL_TONE_CLASSES: Record<PillTone, string> = {
  success: 'bg-chatbox-background-success-secondary text-chatbox-tint-success',
  brand: 'bg-chatbox-background-brand-secondary text-chatbox-tint-brand',
  warning: 'bg-chatbox-background-warning-secondary text-chatbox-tint-warning',
  error: 'bg-chatbox-background-error-secondary text-chatbox-tint-error',
  neutral: 'bg-chatbox-background-gray-secondary text-chatbox-tint-secondary',
}

const DOT_TONE_CLASSES: Record<PillTone, { dot: string; text: string }> = {
  success: { dot: 'bg-chatbox-tint-success', text: 'text-chatbox-tint-success' },
  brand: { dot: 'bg-chatbox-tint-brand', text: 'text-chatbox-tint-brand' },
  warning: { dot: 'bg-chatbox-tint-warning', text: 'text-chatbox-tint-warning' },
  error: { dot: 'bg-chatbox-tint-error', text: 'text-chatbox-tint-error' },
  neutral: { dot: 'bg-chatbox-tint-tertiary', text: 'text-chatbox-tint-secondary' },
}

export function StatusPill({ tone, children }: { tone: PillTone; children: ReactNode }) {
  return (
    <span
      className={clsx(
        'inline-flex items-center px-2 rounded-full text-xs leading-5 whitespace-nowrap',
        PILL_TONE_CLASSES[tone]
      )}
    >
      {children}
    </span>
  )
}

export function StatusDot({ tone, children }: { tone: PillTone; children: ReactNode }) {
  const styles = DOT_TONE_CLASSES[tone]
  return (
    <span className={clsx('inline-flex items-center gap-1.5 text-xs leading-4 whitespace-nowrap', styles.text)}>
      <span className={clsx('w-1.5 h-1.5 rounded-full shrink-0', styles.dot)} />
      {children}
    </span>
  )
}

export function LocationPill({ location }: { location: ServiceLocation }) {
  const { t } = useTranslation()
  if (location === 'local') return <StatusPill tone="neutral">{t('This device')}</StatusPill>
  if (location === 'remote') return <StatusPill tone="warning">{t('Remote server')}</StatusPill>
  return <StatusPill tone="neutral">{t('Location unknown')}</StatusPill>
}

export function TypePanel({
  panelRef,
  title,
  description,
  action,
  children,
}: {
  panelRef?: Ref<HTMLElement>
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
  children: ReactNode
}) {
  const titleId = useId()
  return (
    <section ref={panelRef} aria-labelledby={titleId} className="flex flex-col gap-2.5 min-w-0">
      <div className="flex items-end justify-between gap-3 px-0.5">
        <div className="flex flex-col flex-1 min-w-0 gap-0.5">
          <Text id={titleId} component="h3" m={0} fz={15} fw={600} lh="22px">
            {title}
          </Text>
          {description && (
            <Text fz={12} lh="18px" c="chatbox-tertiary">
              {description}
            </Text>
          )}
        </div>
        {action}
      </div>
      <div className="flex flex-col gap-2.5">{children}</div>
    </section>
  )
}

export function StandaloneModelCard({
  name,
  badges,
  meta,
  action,
}: {
  name: ReactNode
  badges?: ReactNode
  meta?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="flex items-center gap-3 px-4 py-3.5 rounded-xl border border-solid border-chatbox-border-primary bg-chatbox-background-raised">
      <div className="flex flex-col flex-1 min-w-0 gap-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <Text span fz={14} fw={500} className="break-all">
            {name}
          </Text>
          {badges}
        </div>
        {meta && (
          <Text span fz={12} lh="18px" c="chatbox-tertiary">
            {meta}
          </Text>
        )}
      </div>
      {action}
    </div>
  )
}

/** Second level: models from one source, with the source's state and actions in its header. */
export function SourceGroup({
  name,
  badges,
  meta,
  actions,
  children,
}: {
  name: ReactNode
  badges?: ReactNode
  meta?: ReactNode
  actions?: ReactNode
  children?: ReactNode
}) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col border border-solid border-chatbox-border-primary rounded-xl overflow-hidden min-w-0">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2 bg-chatbox-background-gray-secondary">
        <div className="flex flex-wrap items-center gap-1.5 flex-1 min-w-[200px]">
          <Text span fz={12} c="chatbox-tertiary">
            {t('Source')}
          </Text>
          <Text span fz={13} fw={600}>
            {name}
          </Text>
          {badges}
          {meta && (
            <Text span fz={12} c="chatbox-tertiary">
              {meta}
            </Text>
          )}
        </div>
        {actions}
      </div>
      {children}
    </div>
  )
}

/**
 * The models of one source. A long list scrolls within a fixed maximum height, about six rows, so a service with
 * many models does not stretch the page.
 */
export function ModelList({ children }: { children: ReactNode }) {
  return <div className="max-h-[360px] overflow-y-auto overscroll-contain">{children}</div>
}

/** Third level: one model within a source. */
export function ModelRow({
  name,
  badges,
  meta,
  action,
}: {
  name: ReactNode
  badges?: ReactNode
  meta?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="flex items-center gap-2.5 px-3 py-2.5 border-0 border-t border-solid border-chatbox-border-primary">
      <div className="flex flex-col flex-1 min-w-0 gap-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Text span fz={14} fw={500} className="break-all">
            {name}
          </Text>
          {badges}
        </div>
        {meta && (
          <Text span fz={12} lh="18px" c="chatbox-tertiary">
            {meta}
          </Text>
        )}
      </div>
      {action}
    </div>
  )
}
