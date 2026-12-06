/**
 * `AbortSignal.prototype.throwIfAborted` needs Chrome 100 / Safari 15.4. Android
 * System WebViews older than that still run the mobile app, and first-party code
 * as well as `ai` and `@modelcontextprotocol/sdk` call it directly. Without it
 * a send fails with "x.throwIfAborted is not a function" (#4030). core-js does
 * not polyfill it, so it is installed here, synchronously, before any request.
 */
export function installAbortSignalThrowIfAborted(
  AbortSignalClass: typeof AbortSignal | undefined = globalThis.AbortSignal
): void {
  if (typeof AbortSignalClass !== 'function') return
  if (typeof AbortSignalClass.prototype.throwIfAborted === 'function') return
  Object.defineProperty(AbortSignalClass.prototype, 'throwIfAborted', {
    configurable: true,
    writable: true,
    value: function throwIfAborted(this: AbortSignal): void {
      if (!this.aborted) return
      // Match the native method: throw the reason as-is, or a DOMException AbortError
      // when the runtime predates `AbortSignal.reason`.
      if (this.reason !== undefined) throw this.reason
      if (typeof DOMException === 'function') throw new DOMException('This operation was aborted', 'AbortError')
      const error = new Error('This operation was aborted')
      error.name = 'AbortError'
      throw error
    },
  })
}
