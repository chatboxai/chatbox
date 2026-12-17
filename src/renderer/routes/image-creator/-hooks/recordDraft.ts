import type { ImageGeneration } from '@shared/types'

export interface RecordDraftTarget {
  setPrompt: (prompt: string) => void
  replaceReferenceImages: (images: { storageKey: string }[]) => Promise<void>
}

/** Puts a record's prompt and reference images back into the composer, so resubmitting sends the same request. */
export async function restoreRecordDraft(
  record: Pick<ImageGeneration, 'prompt' | 'referenceImages'>,
  target: RecordDraftTarget
) {
  target.setPrompt(record.prompt)
  await target.replaceReferenceImages(record.referenceImages.map((storageKey) => ({ storageKey })))
}
