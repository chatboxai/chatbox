import { describe, expect, it, vi } from 'vitest'
import { restoreRecordDraft } from './recordDraft'

describe('restoreRecordDraft', () => {
  it('restores the prompt together with every reference image', async () => {
    const setPrompt = vi.fn()
    const replaceReferenceImages = vi.fn().mockResolvedValue(undefined)

    await restoreRecordDraft(
      { prompt: 'A cat in the style of the reference', referenceImages: ['picture:ref-1', 'picture:ref-2'] },
      { setPrompt, replaceReferenceImages }
    )

    expect(setPrompt).toHaveBeenCalledWith('A cat in the style of the reference')
    expect(replaceReferenceImages).toHaveBeenCalledWith([
      { storageKey: 'picture:ref-1' },
      { storageKey: 'picture:ref-2' },
    ])
  })

  it('clears the composer references when the record had none', async () => {
    const replaceReferenceImages = vi.fn().mockResolvedValue(undefined)

    await restoreRecordDraft(
      { prompt: 'Text only', referenceImages: [] },
      { setPrompt: vi.fn(), replaceReferenceImages }
    )

    expect(replaceReferenceImages).toHaveBeenCalledWith([])
  })
})
