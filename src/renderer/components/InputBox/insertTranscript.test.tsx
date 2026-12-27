// @vitest-environment jsdom

import { MantineProvider } from '@mantine/core'
import { act, createElement, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  finish: (_text: string): void => undefined,
  transcribe: vi.fn(),
}))

vi.mock('@/platform', () => ({
  default: {
    type: 'desktop',
    systemSpeech: {
      kind: 'file',
      getStatus: async () => ({ engine: 'qwen3-asr', available: true, localeSupported: true, assetsInstalled: true }),
      transcribe: mocks.transcribe,
    },
  },
}))
vi.mock('@/stores/settingsStore', () => ({
  settingsStore: { getState: () => ({ language: 'zh-Hans', voiceInputCorrection: false }) },
  useSettingsStore: <T,>(selector: (state: { fontSize: number }) => T) => selector({ fontSize: 14 }),
}))
vi.mock('@/stores/toastActions', () => ({ add: vi.fn() }))
vi.mock('@/adapters', () => ({ createModel: vi.fn() }))
vi.mock('@/packages/voice-input/recorder', () => ({
  startRecording: async () => ({ stop: () => new Uint8Array([1]), cancel: vi.fn() }),
}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import { messageDraftStorageKey } from '@/hooks/useMessageInput'
import { insertTranscript } from './insertTranscript'
import { MessageInputField, type MessageInputFieldRef } from './MessageInputField'
import { useVoiceInput } from './useVoiceInput'

let voice: ReturnType<typeof useVoiceInput>
let root: Root | undefined
let container: HTMLElement

/** The input box of one session: its message field and dictation, wired like InputBox. */
function SessionInput({ sessionId }: { sessionId: string }) {
  const fieldRef = useRef<MessageInputFieldRef>(null)
  const draftKey = messageDraftStorageKey(sessionId, false)
  voice = useVoiceInput((text, _send, replaces) => insertTranscript(fieldRef.current, draftKey, text, replaces))
  return createElement(MessageInputField, {
    ref: fieldRef,
    draftKey,
    viewportHeight: 800,
    isReadOnly: false,
    placeholder: '',
    ariaLabel: 'Message',
    autoFocus: false,
    onValueChange: () => undefined,
    onKeyDown: () => undefined,
    onPaste: () => undefined,
  })
}

async function show(sessionId: string) {
  await act(async () =>
    root?.render(createElement(MantineProvider, null, createElement(SessionInput, { key: sessionId, sessionId })))
  )
}

async function dictate() {
  await act(async () => voice.toggle())
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
  await act(async () => voice.toggle())
  expect(voice.phase).toBe('transcribing')
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia ??= (query: string) =>
    ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }) as never
  localStorage.clear()
  mocks.transcribe.mockImplementation(
    () =>
      new Promise<string>((resolve) => {
        mocks.finish = resolve
      })
  )
  container = document.createElement('div')
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  localStorage.clear()
})

describe('dictated text and the session draft', () => {
  it('puts a transcription that finishes after switching sessions into the draft it started in', async () => {
    await show('a')
    await dictate()
    await show('b')
    await act(async () => mocks.finish('第一段。'))

    expect(localStorage.getItem('draft-a')).toBe('第一段。')
    expect(localStorage.getItem('draft-b')).toBeNull()
    await show('a')
    expect(container.querySelector('textarea')?.value).toBe('第一段。')
  })

  it('keeps a transcript delivered just before switching sessions', async () => {
    await show('a')
    await dictate()
    await act(async () => mocks.finish('第一段。'))
    await show('b')

    expect(localStorage.getItem('draft-a')).toBe('第一段。')
    expect(localStorage.getItem('draft-b')).toBeNull()
  })
})
