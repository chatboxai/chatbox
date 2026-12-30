/** @vitest-environment jsdom */

import type { LastUsedModelStore, LastUsedModelStoreState } from '@chatbox/react/stores'
import { MantineProvider } from '@mantine/core'
import type { ImageGenerationModel } from '@shared/types'
import { fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  models: undefined as unknown as LastUsedModelStore,
  chatbox: false,
  settings: {
    providers: {},
    customProviders: [],
    extension: {},
    licenseKey: undefined as string | undefined,
    setSettings: vi.fn(),
  },
}))
vi.mock('@/stores/lastUsedModelStore', async () => {
  const { createLastUsedModelStore, useLastUsedModelStore } = await import('@chatbox/react/stores')
  const store = createLastUsedModelStore({
    storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() },
    skipHydration: true,
  })
  mocks.models = store
  return {
    lastUsedModelStore: store,
    useLastUsedModelStore: <T,>(selector: (state: LastUsedModelStoreState) => T) =>
      useLastUsedModelStore(store, selector),
  }
})
vi.mock('@/stores/settingsStore', () => ({
  useSettingsStore: <T,>(selector: (state: typeof mocks.settings) => T) => selector(mocks.settings),
  settingsStore: { getState: () => mocks.settings },
  getPlatformDefaultDocumentParser: () => ({ type: 'local' }),
}))
vi.mock('@/hooks/useProviders', () => ({ useProviders: () => ({ providers: [{ id: 'custom', name: 'Local' }] }) }))
vi.mock('@/hooks/useImageModelGroups', () => ({
  useImageModelGroups: () => [
    {
      providerId: 'custom',
      label: 'Local',
      models: [
        { modelId: 'generate', displayName: 'Generation Model', imageEditing: false },
        { modelId: 'edit', displayName: 'Editing Model', imageGeneration: false, imageEditing: true },
      ],
    },
    ...(mocks.chatbox
      ? [
          {
            providerId: 'chatbox-ai',
            label: 'Chatbox AI',
            models: [
              { modelId: 'chatbox-editor', displayName: 'Editor', imageGeneration: false, imageEditing: true },
              { modelId: 'chatbox-generator', displayName: 'Generator', imageGeneration: true, imageEditing: false },
            ],
          },
        ]
      : []),
  ],
}))
vi.mock('@ebay/nice-modal-react', () => ({
  default: {
    show: (_name: string, options: { onConfirm: () => void }) => {
      options.onConfirm()
      return Promise.resolve()
    },
  },
}))
vi.mock('@/components/ImageModelSelect', () => ({
  ImageModelSelect: ({
    children,
    selectedModel,
    onSelect,
    purpose,
  }: {
    children: ReactNode
    selectedModel?: ImageGenerationModel
    onSelect: (provider: string, model: string) => void
    purpose: string
  }) => (
    <button
      type="button"
      aria-label="Choose image model"
      data-model={selectedModel?.modelId}
      data-purpose={purpose}
      onClick={() => onSelect('custom', 'edit')}
    >
      {children}
    </button>
  ),
}))
vi.mock('@/components/ModelSelectorV2', () => ({ default: ({ children }: { children: ReactNode }) => <>{children}</> }))
vi.mock('@/components/AdaptiveSelect', () => ({ AdaptiveSelect: () => null }))
vi.mock('@/packages/model-registry', () => ({
  useModelRegistryVersion: vi.fn(),
  enrichModelsFromRegistry: (models: unknown[]) => models,
}))
vi.mock('@/packages/voice-input/useSystemSpeechStatus', () => ({ useSystemSpeechStatus: () => ({}) }))
vi.mock('@/packages/web-search', () => ({ testWebSearchConnection: vi.fn() }))
vi.mock('@/adapters', () => ({ createModelDependencies: vi.fn() }))
vi.mock('@/utils/model-tester', () => ({ pingModel: vi.fn() }))
vi.mock('@/platform', () => ({ default: { type: 'desktop', isDesktopLike: true } }))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => options,
  Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

import { RouteComponent } from './default-models'

describe('Default image models', () => {
  beforeEach(() => {
    mocks.chatbox = false
    mocks.settings.licenseKey = undefined
    mocks.models.setState({ picture: { provider: 'custom', modelId: 'generate' }, pictureEditing: undefined })
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    )
  })
  afterEach(() => vi.unstubAllGlobals())

  it('shows Image Editing below Image generation and saves the two choices independently', () => {
    render(
      <MantineProvider>
        <RouteComponent />
      </MantineProvider>
    )
    const generation = screen.getByText('Image generation').closest('.rounded-xl') as HTMLElement
    const editing = screen.getByText('Image Editing').closest('.rounded-xl') as HTMLElement
    expect(generation.compareDocumentPosition(editing) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(editing).getByRole('button', { name: 'Choose image model' }).getAttribute('data-model')).toBe('edit')
    expect(within(editing).getByRole('button', { name: 'Choose image model' }).getAttribute('data-purpose')).toBe(
      'editing'
    )
    expect(within(generation).getByRole('button', { name: 'Choose image model' }).getAttribute('data-purpose')).toBe(
      'generation'
    )
    fireEvent.click(within(editing).getByRole('button', { name: 'Choose image model' }))
    expect(mocks.models.getState().pictureEditing).toEqual({ provider: 'custom', modelId: 'edit' })
    expect(mocks.models.getState().picture).toEqual({ provider: 'custom', modelId: 'generate' })
    expect(within(editing).getByRole('button', { name: 'Choose image model' }).getAttribute('data-model')).toBe('edit')
    expect(within(generation).getByRole('button', { name: 'Choose image model' }).getAttribute('data-model')).toBe(
      'generate'
    )
  })

  it('resets generation and editing selections to models with the corresponding checkbox enabled', () => {
    mocks.chatbox = true
    mocks.settings.licenseKey = 'test-license'
    render(
      <MantineProvider>
        <RouteComponent />
      </MantineProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Reset selections' }))
    expect(mocks.models.getState().picture).toEqual({ provider: 'chatbox-ai', modelId: 'chatbox-generator' })
    expect(mocks.models.getState().pictureEditing).toEqual({ provider: 'chatbox-ai', modelId: 'chatbox-editor' })
  })
})
