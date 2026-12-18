import { getHomeWelcomeCardMode as getCoreHomeWelcomeCardMode } from '@chatbox/core/application/settings'
import type { HomeWelcomeCardMode as BaseHomeWelcomeCardMode } from '@chatbox/core/application/settings'
import { isRendererCleanScreenshotMode } from './dev-launch'

export type HomeWelcomeCardMode = BaseHomeWelcomeCardMode | 'provider-setup'

/** The home welcome card mode, hidden in clean screenshot mode. */
export function getHomeWelcomeCardMode(params: Parameters<typeof getCoreHomeWelcomeCardMode>[0]): HomeWelcomeCardMode {
  if (isRendererCleanScreenshotMode()) return 'none'
  return getCoreHomeWelcomeCardMode(params)
}
