import { Image } from '@mantine/core'
import ProviderIcon from '@/components/icons/ProviderIcon'
import { getProviderIconSrc } from '@/utils/providerIconSrc'

export { FEATURED_PROVIDER_IDS } from '@shared/provider-settings-presentation'

export function ProviderIconImage({ providerId, size = 32 }: { providerId: string; size?: number }) {
  const iconSrc = getProviderIconSrc(providerId)
  return iconSrc ? (
    <Image w={size} h={size} src={iconSrc} alt={providerId} />
  ) : (
    <ProviderIcon provider={providerId} size={size} />
  )
}
