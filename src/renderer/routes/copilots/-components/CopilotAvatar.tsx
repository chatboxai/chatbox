import { Avatar } from '@mantine/core'
import type { CopilotDetail } from '@shared/types'
import type { ReactNode } from 'react'
import { ImageInStorage } from '@/components/Image'
import { copilotInitial } from './copilotInitial'

const INITIAL_COLORS = ['blue', 'teal', 'violet', 'orange', 'pink', 'indigo'] as const

function initialColor(seed: string) {
  let hash = 0
  for (const char of seed) {
    hash = (hash * 31 + char.charCodeAt(0)) | 0
  }
  return INITIAL_COLORS[Math.abs(hash) % INITIAL_COLORS.length]
}

export interface CopilotAvatarProps {
  copilot: Pick<CopilotDetail, 'id' | 'name' | 'avatar' | 'picUrl'>
  size: number
  radius: number
  children?: ReactNode
}

/** The copilot's own icon, or the first character of its name on a stable color. */
export function CopilotAvatar({ copilot, size, radius, children }: CopilotAvatarProps) {
  const { id, name, avatar, picUrl } = copilot
  const initial = copilotInitial(name)

  if (avatar?.type === 'storage-key') {
    return (
      <div className="relative flex-none" style={{ width: size, height: size }}>
        <div className="h-full w-full overflow-hidden" style={{ borderRadius: radius }}>
          <ImageInStorage storageKey={avatar.storageKey} className="h-full w-full object-cover object-center" />
        </div>
        {children}
      </div>
    )
  }

  const src = avatar?.type === 'url' ? avatar.url : picUrl
  const color = initialColor(id || name)

  return (
    <div className="relative flex-none" style={{ width: size, height: size }}>
      <Avatar
        src={src || null}
        alt={name}
        size={size}
        radius={radius}
        color={color}
        variant="light"
        styles={{ placeholder: { fontSize: Math.round(size * 0.4), fontWeight: 600 } }}
      >
        {initial}
      </Avatar>
      {children}
    </div>
  )
}

export default CopilotAvatar
