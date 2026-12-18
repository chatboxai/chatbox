import { describe, expect, it } from 'vitest'
import { isAbortError, throwAbortErrorIfAborted, throwIfAborted } from './abort'

describe('abort helpers', () => {
  it('throwIfAborted rethrows an Error reason', () => {
    const controller = new AbortController()
    const reason = new Error('stopped by user')
    controller.abort(reason)
    expect(() => throwIfAborted(controller.signal)).toThrow(reason)
  })

  it('throwAbortErrorIfAborted always throws an AbortError', () => {
    const controller = new AbortController()
    controller.abort(new Error('stopped by user'))
    let thrown: unknown
    try {
      throwAbortErrorIfAborted(controller.signal)
    } catch (error) {
      thrown = error
    }
    expect(isAbortError(thrown)).toBe(true)
  })

  it('does nothing for a live or missing signal', () => {
    expect(() => throwAbortErrorIfAborted(new AbortController().signal)).not.toThrow()
    expect(() => throwAbortErrorIfAborted(undefined)).not.toThrow()
  })
})
