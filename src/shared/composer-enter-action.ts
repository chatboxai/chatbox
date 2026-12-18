import type { ShortcutSendValue } from './types'

export type ComposerEnterAction = 'send' | 'send-without-response' | 'steer'

export interface ComposerSendShortcuts {
  inputBoxSendMessage: ShortcutSendValue
  inputBoxSendMessageWithoutResponse: ShortcutSendValue
}

export function resolveComposerEnterAction(
  event: { keyCode: number; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean },
  shortcuts: ComposerSendShortcuts,
  canSteer: boolean
): ComposerEnterAction | null {
  if (event.keyCode !== 13) return null
  const pressed: Record<ShortcutSendValue, boolean> = {
    '': false,
    Enter: !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey,
    'CommandOrControl+Enter': (event.ctrlKey || event.metaKey) && !event.shiftKey,
    'Ctrl+Enter': event.ctrlKey && !event.shiftKey,
    'Command+Enter': event.metaKey,
    'Shift+Enter': event.shiftKey,
    'Ctrl+Shift+Enter': event.ctrlKey && event.shiftKey,
  }
  if (canSteer && pressed['CommandOrControl+Enter']) return 'steer'
  if (pressed[shortcuts.inputBoxSendMessage]) return 'send'
  if (pressed[shortcuts.inputBoxSendMessageWithoutResponse]) return 'send-without-response'
  return null
}
