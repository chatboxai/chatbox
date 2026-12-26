import {
  getHomeWelcomeCardMode as getCoreHomeWelcomeCardMode,
  type HomeWelcomeCardMode,
} from '@chatbox/core/application/settings'
import { CHATBOX_AI_ENABLED } from '@shared/open-build'

export type { HomeWelcomeCardMode }

/**
 * Welcome card on the home/session/image pages promotes Chatbox AI login, trial
 * and license plans. In the open build (BYOK only) it is always hidden.
 */
export function getHomeWelcomeCardMode(
  options: Parameters<typeof getCoreHomeWelcomeCardMode>[0]
): HomeWelcomeCardMode {
  return CHATBOX_AI_ENABLED ? getCoreHomeWelcomeCardMode(options) : 'none'
}
