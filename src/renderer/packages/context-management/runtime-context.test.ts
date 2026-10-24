import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearRuntimeContextWindows, getRuntimeContextWindowSync, refreshRuntimeContextWindow } from './runtime-context'

describe('runtime context cache', () => {
  beforeEach(() => {
    clearRuntimeContextWindows()
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('caches a reading per model until it expires', async () => {
    const read = vi.fn().mockResolvedValueOnce(4096).mockResolvedValueOnce(8192)
    expect(await refreshRuntimeContextWindow('ollama', 'qwen3', read)).toBe(4096)
    expect(await refreshRuntimeContextWindow('ollama', 'qwen3', read)).toBe(4096)
    expect(read).toHaveBeenCalledTimes(1)
    expect(getRuntimeContextWindowSync('ollama', 'qwen3')).toBe(4096)
    expect(getRuntimeContextWindowSync('ollama', 'other')).toBeUndefined()

    vi.advanceTimersByTime(30_000)
    expect(await refreshRuntimeContextWindow('ollama', 'qwen3', read)).toBe(8192)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('shares one request between concurrent refreshes', async () => {
    let resolve: (value: number) => void = () => {}
    const read = vi.fn(
      () =>
        new Promise<number>((r) => {
          resolve = r
        })
    )
    const first = refreshRuntimeContextWindow('ollama', 'qwen3', read)
    const second = refreshRuntimeContextWindow('ollama', 'qwen3', read)
    await Promise.resolve()
    resolve(2048)
    expect(await Promise.all([first, second])).toEqual([2048, 2048])
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('treats a failed read as unknown', async () => {
    const rejecting = vi.fn().mockRejectedValue(new Error('offline'))
    expect(await refreshRuntimeContextWindow('ollama', 'a', rejecting)).toBeUndefined()
    const throwing = vi.fn((): Promise<number> => {
      throw new Error('sync failure')
    })
    expect(await refreshRuntimeContextWindow('ollama', 'b', throwing)).toBeUndefined()
    expect(getRuntimeContextWindowSync('ollama', 'a')).toBeUndefined()
  })

  it('keeps the last known reading when the model is no longer loaded', async () => {
    await refreshRuntimeContextWindow('ollama', 'qwen3', async () => 16_384)
    vi.advanceTimersByTime(30_000)
    expect(await refreshRuntimeContextWindow('ollama', 'qwen3', async () => undefined)).toBe(16_384)
    expect(getRuntimeContextWindowSync('ollama', 'qwen3')).toBe(16_384)
  })
})
