import { appendTranscript } from '@chatbox/core/domain/settings'
import { updateMessageDraft } from '@/hooks/useMessageInput'
import type { MessageInputFieldRef } from './MessageInputField'

/**
 * Puts dictated text into the input, or into the stored draft of `draftKey` once the input is gone (e.g. after
 * switching sessions). Returns the input's new text, or undefined when the text went to the stored draft.
 */
export function insertTranscript(
  input: MessageInputFieldRef | null,
  draftKey: string,
  text: string,
  replaces?: string
): string | undefined {
  if (!input) {
    updateMessageDraft(draftKey, (draft) => appendTranscript(draft, text, replaces))
    return undefined
  }
  const next = appendTranscript(input.getValue(), text, replaces)
  input.setValue(next)
  return next
}
