// @vitest-environment jsdom

import { CHATBOX_VOICE_INPUT, SYSTEM_VOICE_INPUT } from '@chatbox/core/domain/settings'
import { MantineProvider } from '@mantine/core'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const systemSpeech = vi.hoisted(() => ({ kind: 'file' as const, getStatus: vi.fn() }))
vi.mock('@/platform', () => ({ default: { systemSpeech } }))
vi.mock('@/hooks/useProviders', () => ({ useProviders: () => ({ providers: [] }) }))
vi.mock('@/hooks/useScreenChange', () => ({ useIsSmallScreen: () => false }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import { settingsStore } from '@/stores/settingsStore'
import { VoiceInputSlotSelector } from './-voiceInputSlot'

beforeEach(() => {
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
  settingsStore.getState().setSettings({ voiceInputModel: CHATBOX_VOICE_INPUT, voiceInputLanguage: 'zh-CN' })
})

afterEach(cleanup)

describe('VoiceInputSlotSelector', () => {
  it('switches from Chatbox AI to Qwen3-ASR while its model still needs downloading', async () => {
    systemSpeech.getStatus.mockResolvedValue({
      engine: 'qwen3-asr',
      available: true,
      locale: 'zh-CN',
      localeSupported: true,
      assetsInstalled: false,
    })
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MantineProvider>
          <VoiceInputSlotSelector />
        </MantineProvider>
      </QueryClientProvider>
    )

    fireEvent.click(screen.getByRole('textbox', { name: 'Speech recognition' }))
    fireEvent.click(
      await screen.findByRole('option', { name: 'Qwen3-ASR (on-device) · Model download needed (940 MB)' })
    )

    expect(settingsStore.getState().voiceInputModel).toEqual(SYSTEM_VOICE_INPUT)
  })
})
