// @vitest-environment jsdom

import { act, createElement, useEffect, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clearMessageDraft, messageDraftStorageKey, updateMessageDraft, useMessageInput } from './useMessageInput'

let input: ReturnType<typeof useMessageInput>
let root: Root

function NewChatInput() {
  input = useMessageInput(messageDraftStorageKey(undefined, true))
  return null
}

function ClosingInputBox() {
  // Like a dictation that delivers its text while the input box unmounts.
  useEffect(() => () => updateMessageDraft('new-chat', (draft) => `${draft} late`), [])
  return createElement(NewChatInput)
}

function OpeningInputBox() {
  // Like a dictation that delivers its text as soon as the input joins `openDrafts`, before passive effects run.
  useLayoutEffect(() => updateMessageDraft('new-chat', (draft) => `${draft} late`), [])
  return createElement(NewChatInput)
}

async function mount(component: () => null | ReturnType<typeof createElement>) {
  root = createRoot(document.createElement('div'))
  await act(async () => root.render(createElement(component)))
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
})

afterEach(() => {
  localStorage.clear()
})

describe('useMessageInput', () => {
  it('saves the latest input when it unmounts before the delayed save', async () => {
    await mount(NewChatInput)
    await act(async () => input.setMessageInput('Typed'))
    await act(async () => root.unmount())
    expect(localStorage.getItem('new-chat')).toBe('Typed')
  })

  it('does not bring back a cleared draft when it unmounts', async () => {
    await mount(NewChatInput)
    await act(async () => input.setMessageInput('Sent text'))
    await act(async () => input.clearDraft())
    await act(async () => root.unmount())
    expect(localStorage.getItem('new-chat')).toBeNull()
  })
})

describe('clearMessageDraft', () => {
  it('cancels the pending save of the input showing the draft, so unmounting does not bring it back', async () => {
    await mount(NewChatInput)
    await act(async () => input.setMessageInput('Sent text'))
    clearMessageDraft('new-chat')
    await act(async () => root.unmount())
    expect(localStorage.getItem('new-chat')).toBeNull()
  })

  it('removes the stored draft of a session whose input is closed', () => {
    localStorage.setItem('draft-a', 'Draft')
    clearMessageDraft('draft-a')
    expect(localStorage.getItem('draft-a')).toBeNull()
  })
})

describe('updateMessageDraft', () => {
  it('updates the stored draft of a session whose input is closed', () => {
    const key = messageDraftStorageKey('session-a', false)
    localStorage.setItem(key, 'Draft')
    updateMessageDraft(key, (draft) => `${draft} more`)
    expect(localStorage.getItem(key)).toBe('Draft more')
  })

  it('updates the input showing the draft', async () => {
    await mount(NewChatInput)
    await act(async () => input.setMessageInput('Typed'))
    await act(async () => updateMessageDraft('new-chat', (draft) => `${draft} more`))
    expect(input.messageInput).toBe('Typed more')
  })

  it('adds an update made as the input opens to its restored draft', async () => {
    localStorage.setItem('new-chat', 'Saved')
    await mount(OpeningInputBox)
    expect(input.messageInput).toBe('Saved late')
  })

  it('adds an update made while the input unmounts to the input saved just before', async () => {
    await mount(ClosingInputBox)
    await act(async () => input.setMessageInput('Typed'))
    await act(async () => root.unmount())
    expect(localStorage.getItem('new-chat')).toBe('Typed late')
  })
})
