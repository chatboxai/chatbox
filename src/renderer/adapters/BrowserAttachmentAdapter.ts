import type { PickedAsset, PickedAssetContentPort } from '@chatbox/core/application/attachments'
import { bytesToBase64 } from '@shared/utils/base64'
import { getFileUniqKey } from '@/storage/file-uniq-key'

/**
 * Converts DOM File values at the Renderer boundary and keeps the actual File
 * private while an AttachmentService operation is in flight.
 */
export class BrowserAttachmentAdapter implements PickedAssetContentPort {
  private readonly files = new WeakMap<PickedAsset, File>()

  constructor(private readonly resolveUri: (file: File) => string = () => '') {}

  fromFile(file: File): PickedAsset {
    // Preserve the historical storage key before native-path resolution mutates
    // any host-side metadata remembered on the File.
    const id = getFileUniqKey(file)
    const uri = this.resolveUri(file) || file.path || file.name
    const asset: PickedAsset = {
      id,
      uri,
      name: file.name,
      mimeType: file.type,
      size: file.size,
      lastModified: file.lastModified,
    }
    this.files.set(asset, file)
    return asset
  }

  getFile(asset: PickedAsset): File {
    const file = this.files.get(asset)
    if (!file) {
      throw new Error(`Picked asset is no longer available: ${asset.id}`)
    }
    return file
  }

  async readBytes(asset: PickedAsset): Promise<Uint8Array> {
    return new Uint8Array(await this.getFile(asset).arrayBuffer())
  }

  async readDataUrl(asset: PickedAsset): Promise<string> {
    const bytes = await this.readBytes(asset)
    return `data:${asset.mimeType || 'application/octet-stream'};base64,${bytesToBase64(bytes)}`
  }

  release(asset: PickedAsset): void {
    this.files.delete(asset)
  }
}
