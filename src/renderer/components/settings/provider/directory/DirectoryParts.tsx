import { Image, Text } from '@mantine/core'
import {
  DIRECTORY_MIN_USERS,
  type DirectoryCount,
  type DirectoryMetricsNotice,
  directoryApiStyleName,
  formatCompactNumber,
} from '@shared/provider-directory/format'
import type { DirectoryApiStyle } from '@shared/provider-directory/schema'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import CustomProviderIcon from '@/components/CustomProviderIcon'
import { StatusPill } from '@/components/settings/local-models/LocalModelsParts'

export function DirectoryLogo({ id, name, url, size }: { id: string; name: string; url?: string; size: number }) {
  const [failed, setFailed] = useState(false)
  if (!url || failed) {
    return <CustomProviderIcon providerId={id} providerName={name} size={size} />
  }
  return (
    <Image
      src={url}
      alt=""
      w={size}
      h={size}
      radius="md"
      fit="contain"
      className="shrink-0"
      onError={() => setFailed(true)}
    />
  )
}

export function ApiStylePill({ style, primary }: { style: DirectoryApiStyle; primary?: boolean }) {
  return <StatusPill tone={primary ? 'brand' : 'neutral'}>{directoryApiStyleName(style)}</StatusPill>
}

export function useDirectoryNoticeText(notice: DirectoryMetricsNotice): string {
  const { t } = useTranslation()
  return notice === 'collecting' ? t('Collecting data') : t('Data under review')
}

export function DirectoryNoticeText({ notice, size = 14 }: { notice: DirectoryMetricsNotice; size?: number }) {
  return (
    <Text span fz={size} c="chatbox-tertiary">
      {useDirectoryNoticeText(notice)}
    </Text>
  )
}

export function DirectoryCountText({
  count,
  notice,
  size = 14,
}: {
  count: DirectoryCount
  notice?: DirectoryMetricsNotice | null
  size?: number
}) {
  const { i18n } = useTranslation()
  if (notice) {
    return <DirectoryNoticeText notice={notice} size={size} />
  }
  if (count.kind === 'value') {
    return (
      <Text span fz={size} fw={600} className="tabular-nums">
        {formatCompactNumber(count.value, i18n.language)}
      </Text>
    )
  }
  if (count.kind === 'below-threshold') {
    return (
      <Text span fz={size} fw={600} c="chatbox-secondary" className="tabular-nums">
        {`< ${DIRECTORY_MIN_USERS}`}
      </Text>
    )
  }
  return (
    <Text span fz={size} c="chatbox-tertiary">
      —
    </Text>
  )
}
