import { currentBlobStorage } from '@/adapters/CurrentBlobStorage'
import { StorageKeyGenerator } from '@/storage/StoreStorage'

export async function saveImage(category: string, picBase64: string) {
  const storageKey = StorageKeyGenerator.picture(category)
  // 图片需要存储到 indexedDB，如果直接使用 OpenAI 返回的图片链接，图片链接将随着时间而失效
  await currentBlobStorage.set(storageKey, picBase64)
  return storageKey
}

/** Resolves the pixel size of an image data URL. */
export function getBase64ImageSize(base64: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new window.Image()
    const cleanup = () => {
      img.onload = null
      img.onerror = null
      try {
        img.src = ''
      } catch {
        // note: clearing src can throw in some engines; the image is discarded either way.
      }
    }
    img.onload = () => {
      const size = { width: img.width, height: img.height }
      cleanup()
      resolve(size)
    }
    img.onerror = (err) => {
      cleanup()
      reject(err)
    }
    img.src = base64
  })
}
