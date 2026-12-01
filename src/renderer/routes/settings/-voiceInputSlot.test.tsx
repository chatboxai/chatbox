// @vitest-environment jsdom

import {
  CHATBOX_VOICE_INPUT,
  SYSTEM_VOICE_INPUT,
  TRANSCRIPT_CORRECTION_INSTRUCTIONS,
} from '@chatbox/core/domain/settings'
import { MantineProvider } from '@mantine/core'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  systemSpeech: { kind: 'file' as const, getStatus: vi.fn() },
  isSmallScreen: false,
}))
vi.mock('@/platform', () => ({
  default: {
    systemSpeech: mocks.systemSpeech,
    appLog: vi.fn(async () => undefined),
    setStoreValue: vi.fn(async () => undefined),
  },
}))
vi.mock('@/hooks/useProviders', () => ({ useProviders: () => ({ providers: [] }) }))
vi.mock('@/hooks/useScreenChange', () => ({ useIsSmallScreen: () => mocks.isSmallScreen }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import { settingsStore } from '@/stores/settingsStore'
import { VoiceInputSlotSelector } from './-voiceInputSlot'

beforeEach(() => {
  mocks.isSmallScreen = false
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  Element.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  settingsStore.getState().setSettings({
    voiceInputModel: CHATBOX_VOICE_INPUT,
    voiceInputLanguage: 'zh-CN',
    voiceInputCorrection: false,
    voiceInputCorrectionPrompt: undefined,
    licenseKey: 'key',
    licensePlanName: 'Chatbox AI Pro',
  })
})

afterEach(cleanup)

function renderSelector() {
  render(
      <QueryClientProvider client={new QueryClient()}>
        <MantineProvider>
          <VoiceInputSlotSelector />
        </MantineProvider>
      </QueryClientProvider>
  )
}

const UNSUPPORTED = { engine: null, available: false, localeSupported: false, assetsInstalled: false }

describe('VoiceInputSlotSelector', () => {
  it('enables Chatbox AI for paid users and disables it with a plan note for logged-out or free users', async () => {
    mocks.systemSpeech.getStatus.mockResolvedValue(UNSUPPORTED)
    settingsStore.getState().setSettings({ voiceInputModel: undefined })
    renderSelector()
    fireEvent.click(screen.getByRole('textbox', { name: 'Speech recognition' }))
    const paidOption = await screen.findByRole('option', { name: 'Chatbox AI' })
    expect(paidOption.hasAttribute('data-combobox-disabled')).toBe(false)
    expect(screen.queryByText('Requires Lite or higher plan')).toBeNull()
    fireEvent.click(paidOption)
    expect(settingsStore.getState().voiceInputModel).toEqual(CHATBOX_VOICE_INPUT)
    cleanup()

    for (const account of [
      { licenseKey: undefined, licensePlanName: undefined },
      { licenseKey: 'key', licensePlanName: 'Chatbox AI Free' },
    ]) {
      settingsStore.getState().setSettings({ ...account, voiceInputModel: undefined })
      renderSelector()
      fireEvent.click(screen.getByRole('textbox', { name: 'Speech recognition' }))
      await screen.findByRole('option', { name: 'Auto (on-device only)' })
      const disabledOption = await screen.findByRole('option', { name: /Chatbox AI/ })
      expect(disabledOption.getAttribute('data-combobox-disabled')).toBe('true')
      expect(disabledOption.textContent).toContain('Requires Lite or higher plan')
      fireEvent.click(disabledOption)
      expect(settingsStore.getState().voiceInputModel).toBeUndefined()
      cleanup()
    }
  })


  it('shows a Chatbox AI choice saved before a downgrade as Auto', async () => {
    mocks.systemSpeech.getStatus.mockResolvedValue(UNSUPPORTED)
    settingsStore.getState().setSettings({ voiceInputModel: CHATBOX_VOICE_INPUT, licensePlanName: 'Chatbox AI Free' })
    renderSelector()
    const picker = screen.getByRole('textbox', { name: 'Speech recognition' }) as HTMLInputElement
    expect(picker.value).toBe('Auto (on-device only)')
    fireEvent.click(picker)
    await screen.findByRole('option', { name: 'Auto (on-device only)' })
    expect(screen.queryByRole('option', { name: /chatbox-ai/i })).toBeNull()
    const disabledOption = await screen.findByRole('option', { name: /Chatbox AI/ })
    expect(disabledOption.getAttribute('data-combobox-disabled')).toBe('true')
  })

  it('hides system recognition from free users on a device without it', async () => {
    mocks.systemSpeech.getStatus.mockResolvedValue(UNSUPPORTED)
    settingsStore.getState().setSettings({ voiceInputModel: SYSTEM_VOICE_INPUT, licensePlanName: 'Chatbox AI Free' })
    renderSelector()
    const picker = screen.getByRole('textbox', { name: 'Speech recognition' }) as HTMLInputElement
    await waitFor(() => expect(picker.value).toBe('Auto (on-device only)'))
    fireEvent.click(picker)
    await screen.findByRole('option', { name: 'Auto (on-device only)' })
    expect(screen.queryAllByRole('option')).toHaveLength(2)
    expect(screen.queryByRole('option', { name: /System speech recognition|Qwen3-ASR/ })).toBeNull()
    cleanup()

    settingsStore.getState().setSettings({ licensePlanName: 'Chatbox AI Pro' })
    renderSelector()
    fireEvent.click(screen.getByRole('textbox', { name: 'Speech recognition' }))
    await screen.findByRole('option', { name: 'Chatbox AI' })
    expect(screen.queryAllByRole('option')).toHaveLength(3)
  })

  it('keeps correction off by default and edits its prompt once it is turned on', () => {
    mocks.systemSpeech.getStatus.mockResolvedValue(UNSUPPORTED)
    renderSelector()
    expect(screen.queryByRole('textbox', { name: 'Correction prompt' })).toBeNull()

    fireEvent.click(screen.getByRole('switch', { name: /^Correct recognition errors with AI/ }))
    expect(settingsStore.getState().voiceInputCorrection).toBe(true)
    const prompt = screen.getByRole('textbox', { name: 'Correction prompt' }) as HTMLTextAreaElement
    expect(prompt.value).toBe(TRANSCRIPT_CORRECTION_INSTRUCTIONS)
    expect(screen.queryByRole('button', { name: 'Reset to Default' })).toBeNull()

    fireEvent.change(prompt, { target: { value: 'Fix product names.' } })
    expect(settingsStore.getState().voiceInputCorrectionPrompt).toBe('Fix product names.')
    fireEvent.click(screen.getByRole('button', { name: 'Reset to Default' }))
    expect(settingsStore.getState().voiceInputCorrectionPrompt).toBe(undefined)
    expect(prompt.value).toBe(TRANSCRIPT_CORRECTION_INSTRUCTIONS)
  })

  it('switches from Chatbox AI to Qwen3-ASR while its model still needs downloading', async () => {
    mocks.systemSpeech.getStatus.mockResolvedValue({
      engine: 'qwen3-asr',
      available: true,
      locale: 'zh-CN',
      localeSupported: true,
      assetsInstalled: false,
    })
    renderSelector()

    fireEvent.click(screen.getByRole('textbox', { name: 'Speech recognition' }))
    fireEvent.click(
      await screen.findByRole('option', { name: 'Qwen3-ASR (on-device) · Model download needed (940 MB)' })
    )

    expect(settingsStore.getState().voiceInputModel).toEqual(SYSTEM_VOICE_INPUT)
  })

  it('shows Chatbox AI as disabled with the plan note in the mobile drawer too', async () => {
    mocks.isSmallScreen = true
    mocks.systemSpeech.getStatus.mockResolvedValue(UNSUPPORTED)
    settingsStore.getState().setSettings({
      licenseKey: undefined,
      licensePlanName: undefined,
      voiceInputModel: undefined,
    })
    renderSelector()

    fireEvent.click(screen.getByRole('button', { name: 'Speech recognition' }))
    const disabledButton = (await screen.findByRole('button', { name: /Chatbox AI/ })) as HTMLButtonElement
    expect(disabledButton.disabled).toBe(true)
    expect(disabledButton.textContent).toContain('Requires Lite or higher plan')
    fireEvent.click(disabledButton)
    expect(settingsStore.getState().voiceInputModel).toBeUndefined()
  })
})
