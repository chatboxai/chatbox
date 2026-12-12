import NiceModal from '@ebay/nice-modal-react'
import { afterEach, expect, it, vi } from 'vitest'
import { promptForMissingModel } from './missingModelPrompt'

vi.mock('@ebay/nice-modal-react', () => ({ default: { show: vi.fn() } }))
afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

it('completes once if the exit animation event is missing', async () => {
  vi.useFakeTimers()
  vi.mocked(NiceModal.show).mockResolvedValue(true)
  const openProviders = vi.fn()
  const prompt = promptForMissingModel({ providerCount: 0, t: (key) => key, openProviders, openModelSelector: vi.fn() })
  const props = vi.mocked(NiceModal.show).mock.calls[0]?.[1] as { onAfterClose(): void }
  expect(vi.mocked(NiceModal.show).mock.calls[0]?.[0]).toBe('missing-model-confirm')
  let completed = false
  void prompt.then(() => {
    completed = true
  })
  await vi.advanceTimersByTimeAsync(1000)
  expect(completed).toBe(true)
  expect(openProviders).toHaveBeenCalledTimes(1)
  props.onAfterClose()
  expect(openProviders).toHaveBeenCalledTimes(1)
})

it('cancels without action when the owner unmounts before the modal settles', async () => {
  const controller = new AbortController()
  vi.mocked(NiceModal.show).mockReturnValue(new Promise(() => {}))
  const openModelSelector = vi.fn()
  const prompt = promptForMissingModel({
    providerCount: 1,
    t: (key) => key,
    signal: controller.signal,
    openProviders: vi.fn(),
    openModelSelector,
  })
  controller.abort()
  await prompt
  expect(openModelSelector).not.toHaveBeenCalled()
})

it('cancels the pending action if the owner unmounts during exit', async () => {
  vi.useFakeTimers()
  const controller = new AbortController()
  vi.mocked(NiceModal.show).mockResolvedValue(true)
  const openProviders = vi.fn()
  const prompt = promptForMissingModel({
    providerCount: 0,
    t: (key) => key,
    signal: controller.signal,
    openProviders,
    openModelSelector: vi.fn(),
  })
  await Promise.resolve()
  controller.abort()
  await vi.advanceTimersByTimeAsync(1000)
  await prompt
  expect(openProviders).not.toHaveBeenCalled()
})
