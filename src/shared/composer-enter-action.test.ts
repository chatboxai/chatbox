import { describe, expect, it } from 'vitest'
import { type ComposerSendShortcuts, resolveComposerEnterAction } from './composer-enter-action'

describe('composer Enter shortcuts', () => {
  const enter = { keyCode: 13, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }
  const shortcuts: ComposerSendShortcuts = {
    inputBoxSendMessage: 'Ctrl+Enter',
    inputBoxSendMessageWithoutResponse: 'Shift+Enter',
  }

  it('leaves Enter available for newlines and honors both configured send actions', () => {
    expect(resolveComposerEnterAction(enter, shortcuts, false)).toBeNull()
    expect(resolveComposerEnterAction({ ...enter, ctrlKey: true }, shortcuts, false)).toBe('send')
    expect(resolveComposerEnterAction({ ...enter, shiftKey: true }, shortcuts, false)).toBe('send-without-response')
  })

  it('prioritizes steering during generation and ignores IME key events', () => {
    expect(resolveComposerEnterAction({ ...enter, ctrlKey: true }, shortcuts, true)).toBe('steer')
    expect(resolveComposerEnterAction({ ...enter, ctrlKey: true, keyCode: 229 }, shortcuts, true)).toBeNull()
  })
})
