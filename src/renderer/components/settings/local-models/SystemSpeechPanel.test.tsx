// @vitest-environment jsdom

import { CHATBOX_VOICE_INPUT, SYSTEM_VOICE_INPUT, type SystemSpeechStatus } from '@chatbox/core/domain/settings'
import { MantineProvider } from '@mantine/core'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const systemSpeech = vi.hoisted(() => ({
  kind: 'file' as const,
  getStatus: vi.fn(),
  prepare: vi.fn(),
}))
vi.mock('@/platform', () => ({ default: { systemSpeech } }))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, hash, children }: { to: string; hash?: string; children: ReactNode }) => (
    <a href={hash ? `${to}#${hash}` : to}>{children}</a>
  ),
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { percent?: number }) => key.replace('{{percent}}', String(values?.percent)),
  }),
}))

import { SYSTEM_SPEECH_STATUS_KEY } from '@/packages/voice-input/useSystemSpeechStatus'
import { settingsStore } from '@/stores/settingsStore'
import { SystemSpeechPanel } from './SystemSpeechPanel'

const NEEDS_DOWNLOAD: SystemSpeechStatus = {
  engine: 'qwen3-asr',
  available: true,
  locale: 'zh-CN',
  localeSupported: true,
  assetsInstalled: false,
}

function renderPanel(queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MantineProvider>
        <SystemSpeechPanel />
      </MantineProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  systemSpeech.getStatus.mockReset()
  systemSpeech.prepare.mockReset()
  settingsStore.getState().setSettings({ voiceInputModel: CHATBOX_VOICE_INPUT, voiceInputLanguage: 'zh-CN' })
})

afterEach(cleanup)

describe('SystemSpeechPanel', () => {
  it('switches voice input back to Qwen3-ASR before its model is downloaded', async () => {
    systemSpeech.getStatus.mockResolvedValue(NEEDS_DOWNLOAD)
    renderPanel()

    expect(await screen.findByRole('button', { name: 'Download' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Set as voice input default' }))

    expect(settingsStore.getState().voiceInputModel).toEqual(SYSTEM_VOICE_INPUT)
  })
  it('links to the voice input setting in Default Models', async () => {
    systemSpeech.getStatus.mockResolvedValue({ ...NEEDS_DOWNLOAD, assetsInstalled: true })
    renderPanel()

    expect((await screen.findByRole('link', { name: 'Change in Default Models' })).getAttribute('href')).toBe(
      '/settings/default-models#voice-input'
    )
  })
  it('follows a download that kept running while the page was closed', async () => {
    let finish: () => void = () => {}
    systemSpeech.getStatus.mockResolvedValue({ ...NEEDS_DOWNLOAD, downloadProgress: 0.42 })
    systemSpeech.prepare.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        })
    )
    renderPanel()

    expect(await screen.findByText('Downloading… 42%')).toBeTruthy()
    expect(systemSpeech.prepare).toHaveBeenCalledTimes(1)

    systemSpeech.getStatus.mockResolvedValue({ ...NEEDS_DOWNLOAD, assetsInstalled: true })
    await act(async () => finish())
    expect(await screen.findByText('Available')).toBeTruthy()
    expect(systemSpeech.prepare).toHaveBeenCalledTimes(1)
  })

  it('does not restart a download that ended while the page was closed', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    queryClient.setQueryData([SYSTEM_SPEECH_STATUS_KEY, 'zh-CN'], { ...NEEDS_DOWNLOAD, downloadProgress: 0.42 })
    systemSpeech.getStatus.mockResolvedValue(NEEDS_DOWNLOAD)
    renderPanel(queryClient)

    expect(await screen.findByRole('button', { name: 'Download' })).toBeTruthy()
    expect(screen.queryByText('Downloading… 42%')).toBeNull()
    expect(systemSpeech.prepare).not.toHaveBeenCalled()
  })
})
