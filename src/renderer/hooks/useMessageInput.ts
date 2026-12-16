import { debounce } from 'lodash'
import { type Dispatch, type SetStateAction, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'

const DEFAULT_OPTIONS = { saveDraft: true, timeout: 300 }
type Options = typeof DEFAULT_OPTIONS

export function messageDraftStorageKey(sessionId: string | null | undefined, isNewSession: boolean) {
  return isNewSession ? 'new-chat' : `draft-${sessionId}`
}

// The inputs showing a stored draft, by storage key.
const openDrafts = new Map<string, { setMessageInput: Dispatch<SetStateAction<string>>; clearDraft: () => void }>()

/** Updates a stored draft, through its input while one shows it. */
export function updateMessageDraft(key: string, update: (draft: string) => string) {
  const open = openDrafts.get(key)
  if (open) return open.setMessageInput(update)
  localStorage.setItem(key, update(localStorage.getItem(key) ?? ''))
}

/** Clears a stored draft, through its input while one shows it so its pending save cannot bring the draft back. */
export function clearMessageDraft(key: string) {
  const open = openDrafts.get(key)
  if (open) return open.clearDraft()
  localStorage.removeItem(key)
}

/** The draft stored under `draftStorageKey` (see `messageDraftStorageKey`), saved shortly after each change. */
export function useMessageInput(draftStorageKey: string, initialMessage = '', _options: Partial<Options> = {}) {
  const options = {
    ...DEFAULT_OPTIONS,
    ..._options,
  }
  const [messageInput, _setMessageInput] = useState<string>(initialMessage)

  const draftRef = useRef<string>(initialMessage)

  const _debouncedStoreDraft = useMemo(
    () =>
      debounce((message: string) => {
        localStorage.setItem(draftStorageKey, message)
      }, options.timeout),
    [draftStorageKey, options.timeout]
  )

  const storeDraft = useCallback(
    (newMessage: SetStateAction<string>) => {
      let message: string
      if (typeof newMessage === 'string') {
        message = newMessage
      } else {
        // if setMessageInput is called with callback function
        message = newMessage(draftRef.current)
      }

      // should update draftRef outside _debouncedStoreDraft
      draftRef.current = message
      _debouncedStoreDraft(message)
    },
    [_debouncedStoreDraft]
  )

  const setMessageInput: Dispatch<SetStateAction<string>> = useCallback(
    (newMessage) => {
      _setMessageInput(newMessage)
      storeDraft(newMessage)
    },
    [storeDraft]
  )

  const clearDraft = useCallback(() => {
    _setMessageInput('')
    draftRef.current = ''
    _debouncedStoreDraft.cancel()
    localStorage.removeItem(draftStorageKey)
  }, [draftStorageKey, _debouncedStoreDraft])

  // A layout effect, so nothing can update the draft between restoring it and joining `openDrafts`; on unmount the
  // latest input is saved and leaves `openDrafts` before passive cleanups of unmounting parents run, so text they
  // deliver late is added to the saved draft.
  useLayoutEffect(() => {
    const open = { setMessageInput, clearDraft }
    if (options.saveDraft) {
      const draft = localStorage.getItem(draftStorageKey)
      if (draft) {
        _setMessageInput(draft)
        draftRef.current = draft
      }
      openDrafts.set(draftStorageKey, open)
    }
    return () => {
      _debouncedStoreDraft.flush()
      if (openDrafts.get(draftStorageKey) === open) openDrafts.delete(draftStorageKey)
    }
  }, [draftStorageKey, setMessageInput, clearDraft, _debouncedStoreDraft, options.saveDraft])

  return {
    messageInput,
    setMessageInput,
    clearDraft,
    storeDraft,
  }
}
