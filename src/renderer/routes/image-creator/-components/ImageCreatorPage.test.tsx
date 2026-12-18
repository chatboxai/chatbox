/** @vitest-environment jsdom */

import type { GenerateImageParams, StartImageGenerationOptions } from '@chatbox/core/application/image-generation'
import type { LastUsedModelStore, LastUsedModelStoreState } from '@chatbox/react/stores'
import { MantineProvider } from '@mantine/core'
import type { ImageGeneration } from '@shared/types'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import { TooltipProvider } from '@/components/ui/tooltip'

interface State {
  currentRecordId: string | null
  records: ImageGeneration[]
  setCurrentRecordId: (id: string | null) => void
}
const mocks = vi.hoisted(() => ({
  store: undefined as unknown as StoreApi<State>,
  generate: vi.fn<(params: GenerateImageParams, options?: StartImageGenerationOptions) => Promise<string>>(),
  remove: vi.fn<(id: string) => Promise<void>>(),
  count: 0,
  models: undefined as unknown as LastUsedModelStore,
  references: [] as string[],
  editingEnabled: true,
}))

vi.mock('@/stores/imageGenerationStore', async () => {
  const { createStore, useStore } = await import('zustand')
  const store = createStore<State>((set) => ({
    currentRecordId: null,
    records: [],
    setCurrentRecordId: (id) => set({ currentRecordId: id }),
  }))
  mocks.store = store
  return {
    imageGenerationStore: store,
    useCurrentRecordId: () => useStore(store, (state) => state.currentRecordId),
  }
})
vi.mock('@/stores/imageGenerationActions', async () => {
  const { useStore } = await import('zustand')
  return {
    useCurrentGeneratingId: () => null,
    useImageGenerationRecord: (id: string | null) => ({
      data: useStore(mocks.store, (state) => state.records.find((record) => record.id === id)),
    }),
    useImageGenerationConversationRecords: () => ({
      data: useStore(mocks.store, (state) => state.records),
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    }),
    deleteRecord: mocks.remove,
    createAndGenerate: mocks.generate,
    cancelGeneration: vi.fn(),
    retryGeneration: vi.fn(),
  }
})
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
vi.mock('@/hooks/useProviders', () => ({ useProviders: () => ({ providers: [{ id: 'custom', name: 'Local' }] }) }))
vi.mock('@/hooks/useImageModelGroups', () => ({
  useImageModelGroups: () => [
    {
      providerId: 'custom',
      label: 'Local',
      models: [
        { modelId: 'gpt-image-1', displayName: 'Image Model', imageEditing: mocks.editingEnabled },
        {
          modelId: 'edit-model',
          displayName: 'Editing Model',
          imageGeneration: false,
          imageEditing: mocks.editingEnabled,
        },
      ],
    },
  ],
}))
vi.mock('@/hooks/useScreenChange', () => ({ useIsSmallScreen: () => false }))
vi.mock('@/hooks/useHomeWelcomeCardMode', () => ({ useHomeWelcomeCardMode: () => 'none' }))
vi.mock('@/stores/settingsStore', () => ({ useSettingsStore: () => false, settingsStore: { getState: () => ({}) } }))
vi.mock('@/components/common/ChatboxWelcomeCard', () => ({ ChatboxWelcomeCard: () => null }))
vi.mock('@/components/layout/Page', () => ({
  default: ({ children, right }: { children: ReactNode; right: ReactNode }) => (
    <div>
      {right}
      {children}
    </div>
  ),
}))
vi.mock('@/components/ImageModelSelect', () => ({
  ImageModelSelect: ({ children }: { children: ReactNode }) => <>{children}</>,
}))
vi.mock('@/lib/utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/utils')>()),
  getLogger: () => ({ error: vi.fn() }),
}))
vi.mock('@/stores/toastActions', () => ({ add: vi.fn() }))
vi.mock('@/packages/chatbox-cli/image-task-follow-up', () => ({ resumeImageGenerationWithFollowUp: vi.fn() }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../-hooks/useReferenceImageDraft', () => ({
  useReferenceImageDraft: () => ({
    images: mocks.references.map((storageKey) => ({ storageKey })),
    upload: vi.fn(),
    addReference: vi.fn(),
    removeReference: vi.fn(),
    replace: async () => {},
    clear: async () => {},
    beginSubmission: () => ({
      referenceImages: mocks.references,
      parentIds: [],
      commit: vi.fn(),
      rollback: async () => {},
      complete: () => true,
    }),
  }),
}))
vi.mock('./ReferenceImagesPreview', () => ({ ReferenceImagesPreview: () => null }))
vi.mock('./MobileDrawers', () => ({
  MobileHistoryDrawer: () => null,
  MobileModelDrawer: () => null,
  MobileRatioDrawer: () => null,
}))
vi.mock('./HistoryPanel', () => ({
  HistoryPanel: ({
    historyCache,
    onItemClick,
    onDelete,
  }: {
    historyCache: ImageGeneration[]
    onItemClick: (record: ImageGeneration) => void
    onDelete: (id: string) => void
  }) => (
    <aside aria-label="History">
      {historyCache.map((record) => (
        <div key={record.id}>
          <button type="button" onClick={() => onItemClick(record)}>
            Open {record.prompt}
          </button>
          <span>{record.generatedImages[0]}</span>
          <button type="button" onClick={() => onDelete(record.id)}>
            Delete {record.prompt}
          </button>
        </div>
      ))}
    </aside>
  ),
}))
vi.mock('./GeneratedImagesGallery', () => ({
  GeneratedImagesGallery: ({ images }: { images: string[] }) => <div>{images.join(', ')}</div>,
}))
vi.mock('./ImageGenerationErrorTips', () => ({ ImageGenerationErrorTips: () => null }))
vi.mock('./Shimmer', () => ({ LoadingShimmer: () => <div>Generating</div> }))

import { ImageCreatorPage } from '../index'

function renderPage() {
  render(
    <MantineProvider>
      <TooltipProvider>
        <ImageCreatorPage />
      </TooltipProvider>
    </MantineProvider>
  )
}

async function send(prompt: string) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: prompt } })
  fireEvent.click(screen.getByRole('button', { name: /^(Create|Edit) Image$/ }))
  await waitFor(() =>
    expect(
      screen.getByRole('textbox').getAttribute('value') ?? (screen.getByRole('textbox') as HTMLTextAreaElement).value
    ).toBe('')
  )
}

describe('Image Creator conversation workflow', () => {
  beforeEach(() => {
    mocks.count = 0
    mocks.references = []
    mocks.editingEnabled = true
    mocks.models.setState({ picture: { provider: 'custom', modelId: 'gpt-image-1' }, pictureEditing: undefined })
    mocks.store.setState({ currentRecordId: null, records: [] })
    mocks.generate.mockReset().mockImplementation(async (params, options) => {
      const index = ++mocks.count
      const record: ImageGeneration = {
        ...params,
        id: `record-${index}`,
        createdAt: index,
        status: 'done',
        generatedImages: [`AI image ${index}`],
      }
      mocks.store.setState((state) => ({ records: [...state.records, record], currentRecordId: record.id }))
      await options?.onRecordCreated?.(record)
      return record.id
    })
    mocks.remove.mockReset().mockImplementation((id) => {
      mocks.store.setState((state) => ({
        records: state.records.filter((record) => record.id !== id),
        currentRecordId: state.currentRecordId === id ? null : state.currentRecordId,
      }))
      return Promise.resolve()
    })
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    )
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    )
    HTMLDivElement.prototype.scrollTo = vi.fn()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('retains iterations, opens a separate New Creation, and reopens a chat using its latest image', async () => {
    renderPage()
    await send('Original image')
    const conversationId = mocks.generate.mock.calls[0][0].conversationId
    await send('Make it blue')
    expect(mocks.generate.mock.calls[1][0]).toMatchObject({ conversationId, referenceImages: ['AI image 1'] })
    let timeline = screen.getByRole('log')
    expect(timeline.textContent).toContain('Original image')
    expect(timeline.textContent).toContain('AI image 1')
    expect(timeline.textContent).toContain('Make it blue')
    expect(timeline.textContent).toContain('AI image 2')
    let history = screen.getByRole('complementary', { name: 'History' })
    expect(within(history).getAllByRole('button', { name: /^Open / })).toHaveLength(1)
    expect(history.textContent).toContain('AI image 2')
    expect(history.textContent).not.toContain('AI image 1')

    fireEvent.click(screen.getByRole('button', { name: 'New Creation' }))
    expect(screen.queryByRole('log')).toBeNull()
    await send('Other image')
    expect(mocks.generate.mock.calls[2][0].conversationId).not.toBe(conversationId)
    expect(mocks.generate.mock.calls[2][0].referenceImages).toEqual([])
    history = screen.getByRole('complementary', { name: 'History' })
    expect(within(history).getAllByRole('button', { name: /^Open / })).toHaveLength(2)

    await act(async () => fireEvent.click(within(history).getByRole('button', { name: 'Open Original image' })))
    timeline = screen.getByRole('log')
    expect(timeline.textContent).toContain('AI image 1')
    expect(timeline.textContent).toContain('AI image 2')
    expect(timeline.textContent).not.toContain('AI image 3')
    await send('Add clouds')
    expect(mocks.generate.mock.calls[3][0]).toMatchObject({ conversationId, referenceImages: ['AI image 2'] })
    expect(screen.getByRole('complementary', { name: 'History' }).textContent).toContain('AI image 4')
  })

  it('automatically uses the editing model for follow-ups and switches back for New Creation', async () => {
    mocks.models.getState().setPictureEditingModel('custom', 'edit-model')
    renderPage()
    await send('Original image')
    await send('Make it blue')
    expect(mocks.generate.mock.calls[0][0].model).toEqual({ provider: 'custom', modelId: 'gpt-image-1' })
    expect(mocks.generate.mock.calls[1][0].model).toEqual({ provider: 'custom', modelId: 'edit-model' })
    fireEvent.click(screen.getByRole('button', { name: 'New Creation' }))
    await send('Another image')
    expect(mocks.generate.mock.calls[2][0].model).toEqual({ provider: 'custom', modelId: 'gpt-image-1' })
  })

  it('regenerates the original request inside the same image conversation', async () => {
    renderPage()
    await send('Original image')
    await send('Make it blue')

    const timeline = screen.getByRole('log')
    fireEvent.click(within(timeline).getAllByRole('button', { name: 'Regenerate' })[0])
    await waitFor(() => expect(mocks.generate).toHaveBeenCalledTimes(3))
    expect(mocks.generate.mock.calls[2][0]).toMatchObject({
      prompt: 'Original image',
      conversationId: mocks.generate.mock.calls[0][0].conversationId,
      referenceImages: [],
      model: { provider: 'custom', modelId: 'gpt-image-1' },
    })
    expect(timeline.textContent).toContain('AI image 3')
  })

  it('uses the editing model immediately when a new chat has an attached image', async () => {
    mocks.models.getState().setPictureEditingModel('custom', 'edit-model')
    mocks.references = ['uploaded-image']
    renderPage()
    await send('Remove the background')
    expect(mocks.generate.mock.calls[0][0]).toMatchObject({
      model: { provider: 'custom', modelId: 'edit-model' },
      referenceImages: ['uploaded-image'],
    })
  })

  it('does not use a generation-only model for follow-up edits', async () => {
    mocks.editingEnabled = false
    renderPage()
    await send('Original image')
    expect(screen.getByText('Enable Image Editing for an Image model in Model Provider settings.')).not.toBeNull()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Make it blue' } })
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
    expect(mocks.generate).toHaveBeenCalledOnce()
    expect((screen.getByRole('button', { name: 'Edit Image' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('deletes an entire chat while retaining other chats', async () => {
    renderPage()
    await send('Original image')
    await send('Make it blue')
    fireEvent.click(screen.getByRole('button', { name: 'New Creation' }))
    await send('Other image')
    fireEvent.click(screen.getByRole('button', { name: 'Delete Original image' }))
    await waitFor(() => expect(mocks.store.getState().records).toHaveLength(1))
    expect(mocks.remove.mock.calls).toEqual([['record-2'], ['record-1']])
    expect(screen.getByRole('log').textContent).toContain('Other image')
  })
})
