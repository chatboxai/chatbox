// @vitest-environment jsdom

import { MantineProvider } from '@mantine/core'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const systemSpeech = vi.hoisted(() => ({ kind: 'file' as const, getStatus: vi.fn(), prepare: vi.fn() }))
const onDeviceEmbedding = vi.hoisted(() => ({ getStatus: vi.fn(), download: vi.fn(), delete: vi.fn() }))
const embeddingUsage = vi.hoisted(() => ({ current: new Map<string, number>() }))
const localStatuses = vi.hoisted(() => ({ current: [] as ServiceStatus[] }))
vi.mock('@/platform', () => ({ default: { systemSpeech, onDeviceEmbedding, appLog: vi.fn(async () => {}) } }))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: object) => options,
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
  useNavigate: () => vi.fn(),
}))
vi.mock('@/stores/session/crud', () => ({ createEmptyWithModel: vi.fn() }))
vi.mock('@/packages/local-models/use-local-services', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/packages/local-models/use-local-services')>()),
  useLocalServiceStatuses: () => localStatuses.current,
  useKnowledgeBaseEmbeddingUsage: () => embeddingUsage.current,
  useLocalServiceDiscovery: () => ({ state: null, recheck: vi.fn(), run: 0 }),
}))

import { ON_DEVICE_EMBEDDING_MODEL_STRING } from '@shared/on-device-embedding'
import { TooltipProvider } from '@/components/ui/tooltip'
import { LOCAL_SERVICES } from '@/packages/local-models/services'
import type { ServiceStatus } from '@/packages/local-models/use-local-services'
import { settingsStore } from '@/stores/settingsStore'
import { RouteComponent } from './local-models'

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MantineProvider>
        <TooltipProvider>
          <RouteComponent />
        </TooltipProvider>
      </MantineProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  Element.prototype.scrollIntoView = vi.fn()
  settingsStore.getState().setSettings({ voiceInputLanguage: 'zh-CN' })
  systemSpeech.getStatus.mockResolvedValue({
    engine: 'qwen3-asr',
    available: true,
    locale: 'zh-CN',
    localeSupported: true,
    assetsInstalled: true,
  })
  onDeviceEmbedding.getStatus.mockReset().mockResolvedValue({ supported: true, installed: false })
  onDeviceEmbedding.download.mockReset()
  onDeviceEmbedding.delete.mockReset()
  embeddingUsage.current = new Map()
  localStatuses.current = []
})

afterEach(cleanup)

describe('Local Models overview', () => {
  it('links the speech recognition tile to its panel when the recognizer is ready', async () => {
    renderPage()

    const overview = screen.getByRole('navigation', { name: 'Overview' })
    await within(overview).findByText('Available')
    fireEvent.click(within(overview).getByRole('button', { name: /Speech recognition/ }))

    const panel = screen.getByRole('region', { name: 'Speech recognition' })
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toContain(panel)
  })
})

describe('Downloaded embedding model', () => {
  function embeddingPanel() {
    return screen.getByRole('region', { name: 'Knowledge search' })
  }

  it('offers the model for download and shows it as available once downloaded', async () => {
    let finish = () => {}
    onDeviceEmbedding.download.mockImplementation((onProgress: (fraction: number) => void) => {
      onProgress(0.42)
      return new Promise<void>((resolve) => {
        finish = resolve
      })
    })
    renderPage()
    const panel = embeddingPanel()
    await within(panel).findByText('Multilingual E5 Small')
    expect(within(panel).getByText('Recommended')).toBeTruthy()
    expect(within(panel).getByText('On-device offline · About 100 languages · {{size}}')).toBeTruthy()

    onDeviceEmbedding.getStatus.mockResolvedValue({ supported: true, installed: true })
    fireEvent.click(within(panel).getByRole('button', { name: 'Download' }))
    await within(panel).findByText('Downloading… {{percent}}%')
    finish()
    await within(panel).findByText('Available')
    expect(within(panel).getByRole('button', { name: 'Delete' })).toBeTruthy()
  })

  it('counts the downloaded model in the overview', async () => {
    onDeviceEmbedding.getStatus.mockResolvedValue({ supported: true, installed: true })
    renderPage()
    const overview = screen.getByRole('navigation', { name: 'Overview' })
    await within(overview).findByText('{{count}} models')
  })

  it('shows why a download failed', async () => {
    onDeviceEmbedding.download.mockRejectedValue(new Error('checksum mismatch'))
    renderPage()
    const panel = embeddingPanel()
    fireEvent.click(await within(panel).findByRole('button', { name: 'Download' }))
    await within(panel).findByText('checksum mismatch')
    expect(within(panel).getByRole('button', { name: 'Download' })).toBeTruthy()
  })

  it('keeps a model that knowledge bases use', async () => {
    onDeviceEmbedding.getStatus.mockResolvedValue({ supported: true, installed: true })
    embeddingUsage.current = new Map([[ON_DEVICE_EMBEDDING_MODEL_STRING, 2]])
    renderPage()
    const panel = embeddingPanel()
    await within(panel).findByText('In use')
    expect(within(panel).getByText(/Used by \{\{count\}\} knowledge bases/)).toBeTruthy()
    expect(within(panel).getByRole('button', { name: 'Delete' }).hasAttribute('disabled')).toBe(true)
  })

  it('deletes an unused model after confirmation', async () => {
    onDeviceEmbedding.getStatus.mockResolvedValue({ supported: true, installed: true })
    onDeviceEmbedding.delete.mockImplementation(() => {
      onDeviceEmbedding.getStatus.mockResolvedValue({ supported: true, installed: false })
      return Promise.resolve({})
    })
    renderPage()
    const panel = embeddingPanel()
    fireEvent.click(await within(panel).findByRole('button', { name: 'Delete' }))
    expect(onDeviceEmbedding.delete).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByRole('button', { name: 'Delete model' }))
    await within(panel).findByRole('button', { name: 'Download' })
    expect(onDeviceEmbedding.delete).toHaveBeenCalledTimes(1)
  })

  it('explains that the device cannot use knowledge bases', async () => {
    onDeviceEmbedding.getStatus.mockResolvedValue({ supported: false, installed: false })
    renderPage()
    const panel = embeddingPanel()
    await within(panel).findByText(
      "This device doesn't support knowledge bases, so it can't use on-device knowledge search models."
    )
    expect(within(panel).queryByRole('button', { name: 'Download' })).toBeNull()
  })
})

describe('Service model lists', () => {
  function connectedOllama(chat: number, embedding: number): ServiceStatus {
    const service = LOCAL_SERVICES[0]
    return {
      service,
      apiHost: service.defaultApiHost,
      isChecking: false,
      refresh: vi.fn(),
      snapshot: {
        status: 'connected',
        models: [
          ...Array.from({ length: chat }, (_, index) => ({ modelId: `chat-${index}`, kind: 'chat' as const })),
          ...Array.from({ length: embedding }, (_, index) => ({
            modelId: `embed-${index}`,
            kind: 'embedding' as const,
          })),
        ],
      },
    }
  }

  function scrollContainer(element: HTMLElement) {
    let node: HTMLElement | null = element
    while (node && !node.className.includes('overflow-y-auto')) node = node.parentElement
    return node
  }

  it('lists every model of a service inside a scrollable list of limited height', () => {
    localStatuses.current = [connectedOllama(40, 12)]
    renderPage()

    const chatPanel = screen.getByRole('region', { name: 'Chat models' })
    const chatList = scrollContainer(within(chatPanel).getByText('chat-0'))
    expect(chatList?.className).toMatch(/(^|\s)max-h-\[360px\](\s|$)/)
    expect(within(chatList as HTMLElement).getByText('chat-39')).toBeTruthy()
    expect(chatPanel.contains(chatList)).toBe(true)

    const embeddingPanel = screen.getByRole('region', { name: 'Knowledge search' })
    const embeddingList = scrollContainer(within(embeddingPanel).getByText('embed-0'))
    expect(embeddingList?.className).toMatch(/(^|\s)max-h-\[360px\](\s|$)/)
    expect(within(embeddingList as HTMLElement).getByText('embed-11')).toBeTruthy()
  })
})
