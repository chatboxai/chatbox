// @vitest-environment jsdom
import type { ApiRequestOptions } from '@shared/types/adapters'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  responses: new Map<string, unknown>(),
  requests: [] as string[],
}))

vi.mock('@/adapters/RendererModelDependencies', () => ({
  createModelDependencies: async () => ({
    request: {
      apiRequest: async ({ url, method }: ApiRequestOptions) => {
        mocks.requests.push(`${method ?? 'GET'} ${url}`)
        if (!mocks.responses.has(url)) return Promise.resolve(new Response('not found', { status: 404 }))
        return Promise.resolve(new Response(JSON.stringify(await mocks.responses.get(url)), { status: 200 }))
      },
    },
  }),
}))
vi.mock('@/platform', () => ({ default: { type: 'desktop' } }))
vi.mock('@/settings-runtime', async () => {
  const { createStore } = await import('zustand/vanilla')
  return { settingsStore: createStore(() => ({ providers: {} })) }
})
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: vi.fn() }))

import { settingsStore } from '@/settings-runtime'
import type { LocalServiceSnapshot } from './client'
import { LOCAL_SERVICES } from './services'
import {
  connectDiscoveredService,
  isSameServiceModel,
  isServiceConfigured,
  saveServiceModels,
  useLocalServiceDiscovery,
  useLocalServiceStatuses,
} from './use-local-services'

const [ollama, lmStudio] = LOCAL_SERVICES

function serveOllama(models: string[]) {
  mocks.responses.set('http://127.0.0.1:11434/api/tags', { models: models.map((name) => ({ name })) })
}

beforeEach(() => {
  mocks.responses.clear()
  mocks.requests.length = 0
  settingsStore.setState({ providers: {} }, true)
})

describe('isSameServiceModel', () => {
  it('treats a bare Ollama name and its :latest tag as the same model', () => {
    expect(isSameServiceModel('nomic-embed-text', 'nomic-embed-text:latest')).toBe(true)
    expect(isSameServiceModel('qwen3:8b', 'qwen3:8b')).toBe(true)
    expect(isSameServiceModel('qwen3:8b', 'qwen3:4b')).toBe(false)
  })
})

describe('saveServiceModels', () => {
  const snapshot: LocalServiceSnapshot = {
    status: 'connected',
    models: [
      { modelId: 'qwen3:8b', kind: 'chat' },
      { modelId: 'nomic-embed-text', kind: 'embedding' },
    ],
  }

  it('adds new models to the provider list that the Model Provider page uses', () => {
    settingsStore.setState({
      providers: { ollama: { apiHost: 'http://10.0.0.2:11434', models: [{ modelId: 'qwen3:8b' }] } },
    })
    saveServiceModels(ollama, snapshot)
    expect(settingsStore.getState().providers?.ollama).toEqual({
      apiHost: 'http://10.0.0.2:11434',
      models: [
        { modelId: 'qwen3:8b', type: 'chat' },
        { modelId: 'nomic-embed-text', type: 'embedding' },
      ],
    })
  })

  it('skips the write when nothing changed', () => {
    const providers = {
      ollama: {
        models: [
          { modelId: 'qwen3:8b', type: 'chat' as const },
          { modelId: 'nomic-embed-text', type: 'embedding' as const },
        ],
      },
    }
    settingsStore.setState({ providers })
    saveServiceModels(ollama, snapshot)
    expect(settingsStore.getState().providers).toBe(providers)
  })

  it('ignores an unreachable service', () => {
    saveServiceModels(ollama, { status: 'unreachable' })
    expect(settingsStore.getState().providers).toEqual({})
  })
})

describe('connectDiscoveredService', () => {
  it('saves the default address and the models the service reports', async () => {
    serveOllama(['gemma3:4b'])
    await expect(connectDiscoveredService(ollama)).resolves.toMatchObject({ status: 'connected' })
    expect(settingsStore.getState().providers?.ollama).toEqual({
      apiHost: 'http://127.0.0.1:11434',
      models: [{ modelId: 'gemma3:4b', type: 'chat' }],
    })
  })

  it('leaves settings unchanged when the service is not running', async () => {
    await expect(connectDiscoveredService(lmStudio)).resolves.toEqual({ status: 'unreachable' })
    expect(settingsStore.getState().providers).toEqual({})
  })
})

describe('useLocalServiceDiscovery', () => {
  it('checks each unconnected service in turn and reports what it found', async () => {
    serveOllama(['qwen3:8b', 'gemma3:4b'])
    const { result } = renderHook(() => useLocalServiceDiscovery({}))

    await waitFor(() => expect(result.current.state?.phase).toBe('done'))
    expect(result.current.state).toEqual({ phase: 'done', found: [{ service: ollama, modelCount: 2 }] })
    expect(mocks.requests).toContain('GET http://127.0.0.1:1234/api/v0/models')
  })

  it('skips services that are already connected', async () => {
    const { result } = renderHook(() => useLocalServiceDiscovery({ ollama: { models: [{ modelId: 'qwen3:8b' }] } }))
    await waitFor(() => expect(result.current.state?.phase).toBe('done'))
    expect(mocks.requests.some((request) => request.includes(':11434'))).toBe(false)
  })

  it('starts a new pass on recheck', async () => {
    const { result } = renderHook(() => useLocalServiceDiscovery({}))
    await waitFor(() => expect(result.current.state).toEqual({ phase: 'done', found: [] }))

    serveOllama(['qwen3:8b'])
    act(() => result.current.recheck())
    await waitFor(() =>
      expect(result.current.state).toEqual({ phase: 'done', found: [{ service: ollama, modelCount: 1 }] })
    )
    expect(result.current.run).toBe(1)
  })
})

describe('empty service configuration', () => {
  it('keeps a connected empty service configured and out of discovery', async () => {
    serveOllama([])
    await connectDiscoveredService(ollama)
    const providers = settingsStore.getState().providers ?? {}
    expect(isServiceConfigured(providers.ollama)).toBe(true)
    expect(isServiceConfigured({ apiHost: 'http://remote:11434' })).toBe(true)
    expect(isServiceConfigured(undefined)).toBe(false)
    expect(isServiceConfigured({})).toBe(false)
    mocks.requests.length = 0
    const { result } = renderHook(() => useLocalServiceDiscovery(providers))
    await waitFor(() => expect(result.current.state?.phase).toBe('done'))
    expect(mocks.requests.some((request) => request.includes(':11434'))).toBe(false)
  })
})

describe('service refresh ownership', () => {
  it.each(['host', 'proxy'] as const)('does not persist a response after the %s changes', async (changed) => {
    let complete: (value: unknown) => void = () => {}
    mocks.responses.set(
      'http://old:11434/api/tags',
      new Promise((resolve) => {
        complete = resolve
      })
    )
    const providers = { ollama: { apiHost: 'http://old:11434', models: [{ modelId: 'saved' }] } }
    settingsStore.setState({ providers })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    )
    const { result, unmount } = renderHook(() => useLocalServiceStatuses(providers), { wrapper })
    try {
      await waitFor(() => expect(mocks.requests).toContain('GET http://old:11434/api/tags'))
      const next = {
        ollama: { ...providers.ollama, ...(changed === 'host' ? { apiHost: 'http://new:11434' } : { useProxy: true }) },
      }
      act(() => settingsStore.setState({ providers: next }))
      complete({ models: [{ name: 'old-server-model', capabilities: [], details: { context_length: 4096 } }] })
      await waitFor(() => expect(result.current[0].snapshot?.status).toBe('connected'))
      expect(settingsStore.getState().providers).toEqual(next)
    } finally {
      unmount()
      queryClient.clear()
    }
  })
})
