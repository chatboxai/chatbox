// @vitest-environment jsdom

import { MantineProvider } from '@mantine/core'
import type { ImageGeneration } from '@shared/types'
import type { RouteComponent } from '@tanstack/react-router'
import { type ReactNode, Suspense } from 'react'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@/test-utils'

const state = vi.hoisted(() => ({ record: null as ImageGeneration | null }))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}))
vi.mock('@ebay/nice-modal-react', () => ({ default: { show: vi.fn() } }))
vi.mock('@/components/layout/Page', () => ({ default: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/components/common/ChatboxWelcomeCard', () => ({ ChatboxWelcomeCard: () => null }))
vi.mock('@/components/ImageModelSelect', () => ({ ImageModelSelect: () => null }))
vi.mock('@/hooks/useHomeWelcomeCardMode', () => ({ useHomeWelcomeCardMode: () => 'none' }))
vi.mock('@/hooks/useImageModelGroups', () => ({ useImageModelGroups: () => [] }))
vi.mock('@/hooks/useProviders', () => ({ useProviders: () => ({ providers: [] }) }))
vi.mock('@/hooks/useScreenChange', () => ({ useIsSmallScreen: () => false }))
vi.mock('@/packages/chatbox-cli/image-task-follow-up', () => ({ resumeImageGenerationWithFollowUp: vi.fn() }))
vi.mock('@/stores/imageGenerationActions', () => ({
  cancelGeneration: vi.fn(),
  createAndGenerate: vi.fn(),
  deleteRecord: vi.fn(),
  retryGeneration: vi.fn(),
  useCurrentGeneratingId: () => null,
  useImageGenerationConversationRecords: () => ({ data: undefined }),
  useImageGenerationRecord: () => ({ data: state.record }),
}))
vi.mock('@/stores/imageGenerationStore', () => ({
  imageGenerationStore: { getState: vi.fn() },
  useCurrentRecordId: () => 'record',
}))
vi.mock('@/stores/lastUsedModelStore', () => ({
  lastUsedModelStore: { getState: vi.fn() },
  useLastUsedModelStore: () => undefined,
}))
vi.mock('@/stores/queryClient', () => ({ queryClient: {} }))
vi.mock('@/stores/settingsStore', () => ({
  settingsStore: { getState: () => ({}) },
  useSettingsStore: (selector: (value: object) => unknown) => selector({}),
}))
vi.mock('@/stores/toastActions', () => ({ add: vi.fn() }))
vi.mock('./-components/DinoDash', () => ({ DinoDash: () => null }))
vi.mock('./-components/EmptyState', () => ({ EmptyState: () => null }))
vi.mock('./-components/GeneratedImagesGallery', () => ({ GeneratedImagesGallery: () => <div>gallery</div> }))
vi.mock('./-components/HistoryPanel', () => ({ HistoryPanel: () => null }))
vi.mock('./-components/ImageGenerationErrorTips', () => ({ ImageGenerationErrorTips: () => <div>error card</div> }))
vi.mock('./-components/MobileDrawers', () => ({
  MobileHistoryDrawer: () => null,
  MobileModelDrawer: () => null,
  MobileRatioDrawer: () => null,
}))
vi.mock('./-components/PromptDisplay', () => ({ PromptDisplay: () => <div>prompt card</div> }))
vi.mock('./-components/ReferenceImagesPreview', () => ({ ReferenceImagesPreview: () => null }))
vi.mock('./-components/Shimmer', () => ({ LoadingShimmer: () => <div>shimmer</div> }))
vi.mock('./-hooks/useReferenceImageDraft', () => ({
  useReferenceImageDraft: () => ({ images: [] }),
}))

import { Route } from './index'

const ImageCreatorPage = Route.options.component as RouteComponent
const failedRecord: ImageGeneration = {
  id: 'record',
  createdAt: 1,
  model: { provider: 'chatbox-ai', modelId: 'image' },
  prompt: 'a coding cat',
  referenceImages: [],
  generatedImages: [],
  status: 'error',
  errorCode: 'image_generation_failed',
}

async function renderPage(record: ImageGeneration) {
  state.record = record
  const { container } = render(
    <MantineProvider>
      <Suspense>
        <ImageCreatorPage />
      </Suspense>
    </MantineProvider>
  )
  await screen.findByText('prompt card')
  return container.querySelector('img[src*="img-fail-placeholder"]')
}

function isBefore(first: Element, second: Element) {
  return Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING)
}

beforeAll(async () => {
  await ImageCreatorPage.preload?.()
}, 30_000)
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each<[string, Partial<ImageGeneration>]>([
  ['a resumable task', { taskId: 'task' }],
  ['a task the provider finished', { taskId: 'task', taskFinished: true }],
  ['a request without a task ID', { errorCode: undefined, error: 'Image generation was cancelled.' }],
])('shows the failure illustration between the prompt and error cards for %s', async (_name, overrides) => {
  const illustration = await renderPage({ ...failedRecord, ...overrides })

  expect(illustration).not.toBeNull()
  expect(isBefore(illustration as Element, screen.getByText('error card'))).toBe(true)
  expect(isBefore(screen.getByText('prompt card'), illustration as Element)).toBe(true)
})

it('shows the images instead of the failure illustration when a failed record kept some', async () => {
  expect(await renderPage({ ...failedRecord, generatedImages: ['image-key'] })).toBeNull()
  expect(screen.getByText('error card')).toBeTruthy()
  expect(screen.getByText('gallery')).toBeTruthy()
})

it('shows no failure illustration while a retry is generating', async () => {
  expect(await renderPage({ ...failedRecord, status: 'generating', errorCode: undefined })).toBeNull()
  expect(screen.getByText('shimmer')).toBeTruthy()
})
