import { Loader } from '@mantine/core'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'

/** Shown while opening a conversation does one-time preparation work, such as indexing its files. */
export function SessionPreparationStatus({ className }: { className?: string }) {
  const { t } = useTranslation()
  const label = t('Preparing this conversation…')
  return (
    <div
      role="status"
      aria-label={label}
      className={cn('flex flex-col items-center justify-center gap-2 text-center', className)}
    >
      <div className="flex items-center gap-2 text-sm text-chatbox-tint-secondary">
        <Loader size="xs" aria-hidden="true" />
        <span>{label}</span>
      </div>
      <span className="text-xs text-chatbox-tint-tertiary">{t('This happens once per conversation.')}</span>
    </div>
  )
}
