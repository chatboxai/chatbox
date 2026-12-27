import type { AttachmentContentPort, BlobStoragePort } from '@chatbox/core/ports'
import { fitModelImageDimensions } from '@shared/image-dimensions'
import { resizeImageDataUrl } from '@/packages/pic_utils'
import { CurrentBlobStorage } from './CurrentBlobStorage'

/**
 * Attachment content resolver backed by the current blob store. Read failures
 * retain the existing AttachmentResolver behavior and resolve to null.
 */
export class CurrentAttachmentAdapter implements AttachmentContentPort {
  constructor(private readonly blobStorage: Pick<BlobStoragePort, 'get'> = new CurrentBlobStorage()) {}

  async read(storageKey: string): Promise<string | null> {
    const content = await this.blobStorage.get(storageKey).catch(() => null)
    return content && fitModelImageDimensions(content, resizeImageDataUrl)
  }
}
