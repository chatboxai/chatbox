import { describe, expect, it } from 'vitest'
import { installAbortSignalThrowIfAborted } from './abort-signal-polyfill'

/** A subclass whose prototype hides the native method, as on WebViews older than Chrome 100. */
function createLegacyAbortSignalClass() {
  class LegacyAbortSignal {
    aborted = false
    reason: unknown = undefined
  }
  Object.defineProperty(LegacyAbortSignal.prototype, 'throwIfAborted', { value: undefined, configurable: true })
  return LegacyAbortSignal as unknown as typeof AbortSignal
}

describe('installAbortSignalThrowIfAborted', () => {
  it('adds throwIfAborted when the runtime lacks it', () => {
    const LegacyAbortSignal = createLegacyAbortSignalClass()
    installAbortSignalThrowIfAborted(LegacyAbortSignal)

    const signal = new (LegacyAbortSignal as unknown as new () => { aborted: boolean; reason: unknown } & AbortSignal)()
    expect(() => signal.throwIfAborted()).not.toThrow()

    const reason = new Error('stopped by user')
    signal.aborted = true
    signal.reason = reason
    expect(() => signal.throwIfAborted()).toThrow(reason)
  })

  it('throws an AbortError when an aborted signal has no reason', () => {
    const LegacyAbortSignal = createLegacyAbortSignalClass()
    installAbortSignalThrowIfAborted(LegacyAbortSignal)
    const signal = new (LegacyAbortSignal as unknown as new () => { aborted: boolean } & AbortSignal)()
    signal.aborted = true

    expect(() => signal.throwIfAborted()).toThrow(expect.objectContaining({ name: 'AbortError' }))
  })

  it('leaves a native implementation untouched', () => {
    const native = AbortSignal.prototype.throwIfAborted
    installAbortSignalThrowIfAborted()
    expect(AbortSignal.prototype.throwIfAborted).toBe(native)
  })
})
