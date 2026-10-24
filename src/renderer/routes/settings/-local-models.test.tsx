// @vitest-environment jsdom

import { MantineProvider } from '@mantine/core'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const systemSpeech = vi.hoisted(() => ({ kind: 'file' as const, getStatus: vi.fn(), prepare: vi.fn() }))
vi.mock('@/platform', () => ({ default: { systemSpeech } }))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: object) => options,
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
  useNavigate: () => vi.fn(),
}))
vi.mock('@/stores/session', () => ({ createEmptyWithModel: vi.fn() }))
vi.mock('@/packages/local-models/use-local-services', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/packages/local-models/use-local-services')>()),
  useLocalServiceStatuses: () => [],
  useKnowledgeBaseEmbeddingUsage: () => new Map(),
  useLocalServiceDiscovery: () => ({ state: null, recheck: vi.fn(), run: 0 }),
}))

import { settingsStore } from '@/stores/settingsStore'
import { RouteComponent } from './local-models'

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  Element.prototype.scrollIntoView = vi.fn()
  settingsStore.getState().setSettings({ voiceInputLanguage: 'zh-CN' })
})

afterEach(cleanup)

describe('Local Models overview', () => {
  it('links the speech recognition tile to its panel when the recognizer is ready', async () => {
    systemSpeech.getStatus.mockResolvedValue({
      engine: 'qwen3-asr',
      available: true,
      locale: 'zh-CN',
      localeSupported: true,
      assetsInstalled: true,
    })
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MantineProvider>
          <RouteComponent />
        </MantineProvider>
      </QueryClientProvider>
    )

    const overview = screen.getByRole('navigation', { name: 'Overview' })
    await within(overview).findByText('Available')
    fireEvent.click(within(overview).getByRole('button', { name: /Speech recognition/ }))

    const panel = screen.getByRole('region', { name: 'Speech recognition' })
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toContain(panel)
  })
})
