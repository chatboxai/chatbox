// @vitest-environment jsdom

import { MantineProvider } from '@mantine/core'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn(
    (query: string): MediaQueryList => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    })
  ),
})

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/platform', () => ({
  default: {
    type: 'mobile',
    openLink: vi.fn(),
    appLog: vi.fn(async () => undefined),
    setStoreValue: vi.fn(async () => undefined),
  },
}))
vi.mock('@/modals/settings-navigation', () => ({ navigateToSettings: vi.fn() }))
vi.mock('./useVoiceInput', () => ({ openPrivacySettings: vi.fn() }))

import type { VoiceInputController } from './useVoiceInput'
import { settingsStore } from '@/stores/settingsStore'
import { isMobileVoiceTakeover, MobileVoiceInputPanel, VoiceInputPanel } from './VoiceInput'

function controller(overrides: Partial<VoiceInputController>): VoiceInputController {
  return {
    phase: 'recording',
    elapsed: 5,
    levelRef: { current: 0 },
    silent: false,
    partial: '',
    error: undefined,
    downloadProgress: 0,
    assetsLocale: undefined,
    assetsEngine: null,
    missingLanguage: undefined,
    toggle: vi.fn(),
    stop: vi.fn(),
    stopAndSend: vi.fn(),
    cancel: vi.fn(),
    retry: vi.fn(),
    chooseChatboxAI: vi.fn(),
    downloadAssets: vi.fn(async () => undefined),
    ...overrides,
  }
}

function renderPanel(voice: VoiceInputController, hasDraft = false) {
  const onSend = vi.fn()
  render(
    <MantineProvider>
      <MobileVoiceInputPanel voice={voice} hasDraft={hasDraft} onSend={onSend} />
    </MantineProvider>
  )
  return onSend
}

afterEach(cleanup)

describe('MobileVoiceInputPanel', () => {
  it('keeps Send unavailable until live recognition hears something, and stops or cancels from the row', () => {
    const voice = controller({})
    renderPanel(voice)

    expect(screen.getByText('Listening')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Send message' }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Stop recording' }))
    expect(voice.stop).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(voice.cancel).toHaveBeenCalledTimes(1)
  })

  it('sends a cloud recording, which has no live text', () => {
    const onSend = renderPanel(controller({ partial: undefined }))

    expect(screen.getByText('Recording · Transcribed after you stop')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    expect(onSend).toHaveBeenCalledTimes(1)
  })

  it('shows the live text, the silence hint and the countdown near the limit', () => {
    renderPanel(controller({ partial: '你好世界', elapsed: 52 }))
    expect(screen.getByText('你好世界')).toBeTruthy()
    expect(screen.getByText('{{time}} left')).toBeTruthy()
    cleanup()

    renderPanel(controller({ silent: true }))
    expect(screen.getByText('No sound detected. Check your microphone.')).toBeTruthy()
  })

  it('keeps Send available while recognizing', () => {
    renderPanel(controller({ phase: 'transcribing', partial: undefined }))

    expect(screen.getByText('Recognizing speech…')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Stop recording' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Send message' }).hasAttribute('disabled')).toBe(false)
  })

  it('keeps Send available while live recognition finishes after a stop with no text yet', () => {
    // The state the hook is in after Stop before the recognizer reported any text.
    renderPanel(controller({ phase: 'transcribing', partial: '' }))

    expect(screen.getByRole('button', { name: 'Send message' }).hasAttribute('disabled')).toBe(false)
  })

  it('reports a failure with the kept text, retries it, and sends the draft after closing it', () => {
    const voice = controller({
      phase: 'error',
      partial: undefined,
      error: { message: 'Service error 503', kept: true },
    })
    const onSend = renderPanel(voice, true)

    expect(screen.getByText('Voice input failed')).toBeTruthy()
    expect(screen.getByText('· Recognized text was kept')).toBeTruthy()
    expect(screen.getByText('Service error 503')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(voice.retry).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    expect(voice.cancel).toHaveBeenCalledTimes(1)
    expect(onSend).toHaveBeenCalledTimes(1)
  })
})

describe('isMobileVoiceTakeover', () => {
  it('takes over while dictating and for failures without a setup action', () => {
    expect(isMobileVoiceTakeover(controller({ phase: 'checking' }))).toBe(false)
    expect(isMobileVoiceTakeover(controller({ phase: 'correcting' }))).toBe(true)
    expect(isMobileVoiceTakeover(controller({ phase: 'error', error: { message: 'failed' } }))).toBe(true)
    expect(
      isMobileVoiceTakeover(controller({ phase: 'error', error: { message: 'denied', action: 'microphone-settings' } }))
    ).toBe(false)
  })
})

describe('VoiceInputPanel choosing an engine', () => {
  function renderChooser() {
    render(
      <MantineProvider>
        <VoiceInputPanel voice={controller({ phase: 'choose-engine' })} />
      </MantineProvider>
    )
  }

  it('offers Chatbox AI to paid Chatbox AI users', () => {
    settingsStore.getState().setSettings({ licenseKey: 'key', licensePlanName: 'Chatbox AI Pro' })
    renderChooser()
    expect(screen.getByRole('button', { name: 'Use Chatbox AI (audio is uploaded for processing)' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Choose another provider…' })).toBeTruthy()
  })

  it('only offers other providers to users without a paid Chatbox AI plan', () => {
    for (const license of [
      { licenseKey: undefined, licensePlanName: undefined },
      { licenseKey: 'key', licensePlanName: 'Chatbox AI Free' },
    ]) {
      settingsStore.getState().setSettings(license)
      renderChooser()
      expect(screen.queryByRole('button', { name: 'Use Chatbox AI (audio is uploaded for processing)' })).toBeNull()
      expect(screen.getByRole('button', { name: 'Choose another provider…' })).toBeTruthy()
      cleanup()
    }
  })
})
