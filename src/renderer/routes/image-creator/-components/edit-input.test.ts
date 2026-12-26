import type { ImageGeneration } from '@shared/types'
import { describe, expect, it } from 'vitest'
import { getImageCreatorInput } from './edit-input'

function record(patch: Partial<ImageGeneration> = {}): ImageGeneration {
  return {
    id: 'creation',
    prompt: 'a bird',
    model: { provider: 'openai', modelId: 'gpt-image-1' },
    createdAt: 1,
    status: 'done',
    referenceImages: ['original-upload'],
    generatedImages: ['first', 'latest'],
    ...patch,
  }
}

describe('Image Creator editing input', () => {
  it('generates from text in a new creation and edits an upload immediately', () => {
    expect(getImageCreatorInput(null, [], [])).toEqual({ referenceImages: [], parentIds: [] })
    expect(getImageCreatorInput(null, ['upload'], [])).toEqual({ referenceImages: ['upload'], parentIds: [] })
  })

  it('uses the latest generated image instead of the original reference', () => {
    expect(getImageCreatorInput(record(), [], [])).toEqual({ referenceImages: ['latest'], parentIds: ['creation'] })
  })

  it('uses each successive edited image as the next input', () => {
    const first = getImageCreatorInput(record(), [], [])
    const edited = record({ id: 'edit', referenceImages: first.referenceImages, generatedImages: ['edited'] })
    expect(getImageCreatorInput(edited, [], [])).toEqual({ referenceImages: ['edited'], parentIds: ['edit'] })
  })

  it('retains the edit input after an error or cancellation', () => {
    expect(
      getImageCreatorInput(record({ status: 'error', generatedImages: [], referenceImages: ['latest'] }), [], [])
    ).toEqual({ referenceImages: ['latest'], parentIds: ['creation'] })
  })

  it('includes additional uploads without duplicating the current image or parent', () => {
    expect(getImageCreatorInput(record(), ['latest', 'additional'], ['creation', 'other'])).toEqual({
      referenceImages: ['latest', 'additional'],
      parentIds: ['creation', 'other'],
    })
  })
})
