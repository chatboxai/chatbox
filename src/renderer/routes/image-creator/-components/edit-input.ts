import type { ImageGeneration } from '@shared/types'

/** Keep editing the latest output, or the same input after an unsuccessful edit. */
export function getImageCreatorInput(
  record: ImageGeneration | null | undefined,
  references: string[],
  parentIds: string[]
): { referenceImages: string[]; parentIds: string[] } {
  const latestImage = record?.generatedImages.at(-1)
  const previousImages = latestImage ? [latestImage] : (record?.referenceImages ?? [])
  return {
    referenceImages: [...new Set([...previousImages, ...references])],
    parentIds: [...new Set([...(record && previousImages.length ? [record.id] : []), ...parentIds])],
  }
}
