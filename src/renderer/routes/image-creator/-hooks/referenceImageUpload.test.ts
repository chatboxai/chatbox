/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  set: vi.fn().mockResolvedValue(undefined),
  remove: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@/stores/imageGenerationActions', () => ({
  getImageGenerationService: () => ({ protectReferences: () => () => {} }),
}))
vi.mock('@/adapters/CurrentBlobStorage', () => ({ currentBlobStorage: mocks }))
vi.mock('@/stores/toastActions', () => ({ add: vi.fn() }))
vi.mock('@/stores/queryClient', () => ({ queryClient: { setQueryData: vi.fn() } }))
vi.mock('@/lib/utils', () => ({ getLogger: () => ({ error: vi.fn() }) }))
vi.mock('@/storage/StoreStorage', () => ({ StorageKeyGenerator: { picture: () => 'picture:fixture' } }))

import { useReferenceImageDraft } from './useReferenceImageDraft'

vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
  drawImage: vi.fn(),
} as unknown as CanvasRenderingContext2D)
vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,cG5n')
class FakeImage {
  naturalWidth = 1
  naturalHeight = 1
  onload: (() => void) | null = null
  set src(_value: string) {
    this.onload?.()
  }
}
vi.stubGlobal('Image', FakeImage)
it('sends a backend-supported reference format for an accepted image', async () => {
  const { result } = renderHook(() => useReferenceImageDraft())
  const bytes = Uint8Array.from(
    atob('Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAA////AA=='),
    (c) => c.charCodeAt(0)
  )
  act(() => result.current.upload([new File([bytes], 'reference.bmp', { type: 'image/bmp' })]))
  await waitFor(() => expect(mocks.set).toHaveBeenCalledOnce())
  expect(mocks.set.mock.calls[0][1]).toMatch(/^data:image\/(png|jpeg|jpg|webp|gif);base64,/)
})
