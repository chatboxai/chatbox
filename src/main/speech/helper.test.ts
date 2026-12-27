import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }))
vi.mock('electron', () => ({ app: { isPackaged: false } }))

import { runSpeechHelper, SpeechHelperError } from './helper'

function createChild() {
  return Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
  })
}

let child: ReturnType<typeof createChild>

beforeEach(() => {
  vi.useFakeTimers()
  child = createChild()
  mocks.spawn.mockReset().mockReturnValue(child)
})

afterEach(() => {
  vi.useRealTimers()
})

async function flush() {
  await vi.advanceTimersByTimeAsync(0)
}

describe('runSpeechHelper', () => {
  it('passes the command arguments and resolves with the last JSON line', async () => {
    const onLine = vi.fn()
    const pending = runSpeechHelper('/helper', ['transcribe', '--file', '/tmp/a.wav', '--locale', 'zh-CN'], {
      timeoutMs: 1000,
      onLine,
    })
    child.stdout.write('{"progress":0.5}\n{"text":"你好"}\n')
    await flush()
    child.emit('close', 0)

    await expect(pending).resolves.toEqual({ text: '你好' })
    expect(mocks.spawn).toHaveBeenCalledWith(
      '/helper',
      ['transcribe', '--file', '/tmp/a.wav', '--locale', 'zh-CN'],
      expect.objectContaining({ stdio: ['ignore', 'pipe', 'pipe'] })
    )
    expect(onLine).toHaveBeenCalledWith({ progress: 0.5 })
  })

  it('reports helper errors with their code', async () => {
    const pending = runSpeechHelper('/helper', ['transcribe'], { timeoutMs: 1000 })
    child.stdout.write('{"error":"Speech recognition permission is not granted","code":"permission-denied"}\n')
    await flush()
    child.emit('close', 1)

    const error = await pending.catch((e: unknown) => e)
    expect(error).toBeInstanceOf(SpeechHelperError)
    expect(error).toMatchObject({ code: 'permission-denied' })
  })

  it('keeps the text of the latest partial line when the helper fails', async () => {
    const pending = runSpeechHelper('/helper', ['transcribe'], { timeoutMs: 1000 })
    child.stdout.write(
      '{"partial":"你好"}\n{"partial":"你好世界"}\n{"error":"Audio decoding failed","code":"failed"}\n'
    )
    await flush()
    child.emit('close', 1)

    await expect(pending).rejects.toMatchObject({ message: 'Audio decoding failed', text: '你好世界' })
  })

  it('resolves with the result even when a partial line comes after it', async () => {
    const pending = runSpeechHelper('/helper', ['transcribe'], { timeoutMs: 1000 })
    child.stdout.write('{"partial":"你好"}\n{"text":"你好世界"}\n{"partial":"你好世"}\n')
    await flush()
    child.emit('close', 0)

    await expect(pending).resolves.toEqual({ text: '你好世界' })
  })

  it('fails with the partial text when the helper exits after partial lines only', async () => {
    const pending = runSpeechHelper('/helper', ['transcribe'], { timeoutMs: 1000 })
    child.stdout.write('{"partial":"你好"}\n')
    await flush()
    child.emit('close', 0)

    await expect(pending).rejects.toMatchObject({ text: '你好' })
  })

  it('keeps the text recognized before an abort', async () => {
    const controller = new AbortController()
    const pending = runSpeechHelper('/helper', ['transcribe'], { timeoutMs: 1000, signal: controller.signal })
    child.stdout.write('{"partial":"你好"}\n')
    await flush()
    controller.abort()

    await expect(pending).rejects.toMatchObject({ text: '你好' })
  })

  it('keeps the final text when the request is aborted before the helper exits', async () => {
    const controller = new AbortController()
    const pending = runSpeechHelper('/helper', ['transcribe'], { timeoutMs: 1000, signal: controller.signal })
    child.stdout.write('{"partial":"你好"}\n{"text":"你好世界"}\n')
    await flush()
    controller.abort()

    await expect(pending).rejects.toMatchObject({ text: '你好世界' })
  })

  it('kills the helper when it runs past the timeout', async () => {
    const pending = runSpeechHelper('/helper', ['transcribe'], { timeoutMs: 1000 })
    const assertion = expect(pending).rejects.toMatchObject({ code: 'timeout' })
    await vi.advanceTimersByTimeAsync(1000)
    await assertion
    expect(child.kill).toHaveBeenCalled()
  })

  it('kills the helper when the request is aborted', async () => {
    const controller = new AbortController()
    const pending = runSpeechHelper('/helper', ['transcribe'], { timeoutMs: 1000, signal: controller.signal })
    controller.abort()
    await expect(pending).rejects.toBeInstanceOf(SpeechHelperError)
    expect(child.kill).toHaveBeenCalled()
  })

  it('does not start the helper for an already canceled request', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(
      runSpeechHelper('/helper', ['transcribe'], { timeoutMs: 1000, signal: controller.signal })
    ).rejects.toBeInstanceOf(SpeechHelperError)
    expect(mocks.spawn).not.toHaveBeenCalled()
  })

  it('fails on output that is not JSON', async () => {
    const pending = runSpeechHelper('/helper', ['status'], { timeoutMs: 1000 })
    child.stdout.write('Segmentation fault\n')
    await expect(pending).rejects.toThrow('Unexpected speech helper output')
    expect(child.kill).toHaveBeenCalled()
  })

  it('fails when the helper exits without a result', async () => {
    const pending = runSpeechHelper('/helper', ['status'], { timeoutMs: 1000 })
    child.stderr.write('dyld: missing symbol\n')
    await flush()
    child.emit('close', 134)
    await expect(pending).rejects.toThrow('dyld: missing symbol')
  })
})
