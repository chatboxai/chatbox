import {
  getHomeWelcomeCardMode as getCoreHomeWelcomeCardMode,
  type HomeWelcomeCardMode,
} from '@chatbox/core/application/settings'
import { isRendererCleanScreenshotMode } from './dev-launch'

export type { HomeWelcomeCardMode }

/** The home welcome card mode, hidden in clean screenshot mode. */
export function getHomeWelcomeCardMode(params: Parameters<typeof getCoreHomeWelcomeCardMode>[0]): HomeWelcomeCardMode {
  return isRendererCleanScreenshotMode() ? 'none' : getCoreHomeWelcomeCardMode(params)
}
