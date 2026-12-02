/** @vitest-environment jsdom */
import { MantineProvider } from '@mantine/core'
import type { ImageGeneration } from '@shared/types'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConversationTimeline } from './ConversationTimeline'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('./GeneratedImagesGallery', () => ({
  GeneratedImagesGallery: ({
    images,
    onUseAsReference,
  }: {
    images: string[]
    onUseAsReference: (key: string) => void
  }) => (
    <div>
      {images.map((image) => (
        <button key={image} type="button" onClick={() => onUseAsReference(image)}>
          {image}
        </button>
      ))}
    </div>
  ),
}))
vi.mock('./ImageGenerationErrorTips', () => ({
  ImageGenerationErrorTips: ({ record, onRetry }: { record: ImageGeneration; onRetry: () => void }) => (
    <button type="button" onClick={onRetry}>
      {record.error}
    </button>
  ),
}))
vi.mock('./Shimmer', () => ({ LoadingShimmer: () => <div>Generating image</div> }))

function record(id: string, patch: Partial<ImageGeneration> = {}): ImageGeneration {
  return {
    id,
    prompt: `Prompt ${id}`,
    createdAt: 1,
    model: { provider: 'openai', modelId: 'image-model' },
    referenceImages: [],
    generatedImages: [`Image ${id}`],
    status: 'done',
    ...patch,
  }
}

function renderConversation(records: ImageGeneration[]) {
  const onUseAsReference = vi.fn()
  const onRetry = vi.fn()
  const onResume = vi.fn()
  const result = render(
    <MantineProvider>
      <ConversationTimeline
        records={records}
        generating={false}
        getModelDisplayName={() => 'Image Model'}
        onUseAsReference={onUseAsReference}
        onRetry={onRetry}
        onResume={onResume}
        onReport={vi.fn()}
      />
    </MantineProvider>
  )
  return { ...result, onUseAsReference, onRetry, onResume }
}

describe('Image Creator chat timeline', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    )
  })
  afterEach(() => vi.unstubAllGlobals())
  it('renders each prompt before its response and retains all previous iterations', () => {
    const { container, onUseAsReference } = renderConversation([record('original'), record('edit')])
    const content = container.textContent ?? ''
    expect(content.indexOf('Prompt original')).toBeLessThan(content.indexOf('Image original'))
    expect(content.indexOf('Image original')).toBeLessThan(content.indexOf('Prompt edit'))
    expect(content.indexOf('Prompt edit')).toBeLessThan(content.indexOf('Image edit'))
    fireEvent.click(screen.getByText('Image original'))
    expect(onUseAsReference).toHaveBeenCalledWith('Image original', 'original')
  })

  it('keeps the original image visible while a reply is pending or fails', () => {
    const { container, onRetry } = renderConversation([
      record('original'),
      record('pending', { generatedImages: [], status: 'pending' }),
      record('failed', { generatedImages: [], status: 'error', error: 'Editing is unsupported' }),
    ])
    expect(container.textContent).toContain('Image original')
    expect(container.textContent).toContain('Generating image')
    fireEvent.click(screen.getByText('Editing is unsupported'))
    expect(onRetry).toHaveBeenCalledWith('failed')
  })
})
