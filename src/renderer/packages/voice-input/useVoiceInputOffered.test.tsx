// @vitest-environment jsdom

import { CHATBOX_VOICE_INPUT, type SystemSpeechStatus } from '@chatbox/core/domain/settings'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const platform = vi.hoisted(() => ({
  default: {
    systemSpeech: { kind: 'live' as const, getStatus: vi.fn() } as
      | { kind: 'live'; getStatus: ReturnType<typeof vi.fn> }
      | undefined,
    appLog: vi.fn(async () => undefined),
    setStoreValue: vi.fn(async () => undefined),
  },
}))
vi.mock('@/platform', () => platform)

import { settingsStore } from '@/stores/settingsStore'
import { useVoiceInputOffered } from './useVoiceInputOffered'

const getStatus = vi.fn()
const ANDROID_12: SystemSpeechStatus = {
  engine: 'android-speech-recognizer',
  available: false,
  localeSupported: false,
  assetsInstalled: false,
}
const ON_DEVICE: SystemSpeechStatus = {
  engine: 'android-speech-recognizer',
  available: true,
  locale: 'zh-CN',
  localeSupported: true,
  assetsInstalled: true,
}
const FREE = { licenseKey: 'key', licensePlanName: 'Chatbox AI Free' }
const PAID = { licenseKey: 'key', licensePlanName: 'Chatbox AI Pro' }

function offered() {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      {children}
    </QueryClientProvider>
  )
  return renderHook(() => useVoiceInputOffered(), { wrapper })
}

beforeEach(() => {
  getStatus.mockReset()
  platform.default.systemSpeech = { kind: 'live', getStatus }
  settingsStore.getState().setSettings({
    voiceInputModel: undefined,
    voiceInputLanguage: 'zh-CN',
    licenseKey: undefined,
    licenseDetail: undefined,
    licensePlanName: undefined,
  })
})

describe('useVoiceInputOffered', () => {
  it('offers voice input where on-device recognition is available, whatever the plan', async () => {
    getStatus.mockResolvedValue(ON_DEVICE)
    settingsStore.getState().setSettings(FREE)
    const { result } = offered()
    await waitFor(() => expect(result.current).toBe(true))
  })

  it('hides voice input from free users whose recognition language the device cannot take', async () => {
    getStatus.mockResolvedValue({ ...ON_DEVICE, engine: 'qwen3-asr', locale: 'nb-NO', localeSupported: false })
    settingsStore.getState().setSettings({ ...FREE, voiceInputLanguage: 'nb-NO' })
    const { result } = offered()
    await waitFor(() => expect(getStatus).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(result.current).toBe(false)
  })

  it('keeps voice input for a supported language whose recognition still has to be downloaded', async () => {
    getStatus.mockResolvedValue({ ...ON_DEVICE, assetsInstalled: false })
    settingsStore.getState().setSettings(FREE)
    const { result } = offered()
    await waitFor(() => expect(result.current).toBe(true))
  })

  it('offers voice input to paid Chatbox AI users without on-device recognition', async () => {
    getStatus.mockResolvedValue(ANDROID_12)
    settingsStore.getState().setSettings({ ...PAID, voiceInputModel: CHATBOX_VOICE_INPUT })
    const { result } = offered()
    expect(result.current).toBe(true)
    await waitFor(() => expect(getStatus).toHaveBeenCalled())
    expect(result.current).toBe(true)
  })

  it('hides voice input from free users on Android below 13 and platforms without a recognizer', async () => {
    getStatus.mockResolvedValue(ANDROID_12)
    settingsStore.getState().setSettings({ ...FREE, voiceInputModel: CHATBOX_VOICE_INPUT })
    const android = offered()
    await waitFor(() => expect(getStatus).toHaveBeenCalled())
    expect(android.result.current).toBe(false)

    platform.default.systemSpeech = undefined
    settingsStore.getState().setSettings({ licenseKey: undefined, licensePlanName: undefined })
    const web = offered()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(web.result.current).toBe(false)
  })
})
