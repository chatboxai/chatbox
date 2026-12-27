import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

class FakeUtilityProcess extends EventEmitter {
  postMessage = vi.fn()
  kill = vi.fn(() => {
    queueMicrotask(() => this.emit('exit', 0))
    return true
  })
}

const children = vi.hoisted(() => [] as FakeUtilityProcess[])
const fork = vi.hoisted(() => vi.fn())

vi.mock('electron', () => ({ utilityProcess: { fork } }))

import { QWEN3_ASR_IDLE_TIMEOUT_MS, stopQwen3AsrWorker, transcribeQwen3AsrInWorker } from './qwen3-asr-process'

const modelDir = '/models/qwen3-asr'
const wav = new Uint8Array([1, 2, 3])

function transcribe(signal = new AbortController().signal) {
  return transcribeQwen3AsrInWorker(modelDir, wav, signal)
}

/** The ids of the transcriptions posted to a process, in order. */
function postedIds(child: FakeUtilityProcess) {
  return child.postMessage.mock.calls
    .filter(([message]) => message.type === 'transcribe')
    .map(([message]) => message.id)
}

beforeEach(() => {
  vi.useFakeTimers()
  children.length = 0
  fork.mockReset().mockImplementation(() => {
    const child = new FakeUtilityProcess()
    children.push(child)
    return child
  })
})

afterEach(async () => {
  stopQwen3AsrWorker()
  await vi.runAllTimersAsync()
  vi.useRealTimers()
})

describe('transcribeQwen3AsrInWorker', () => {
  it('starts the process on first use and sends every request to it', async () => {
    expect(fork).not.toHaveBeenCalled()
    const first = transcribe()
    const second = transcribe()
    expect(fork).toHaveBeenCalledTimes(1)
    expect(fork.mock.calls[0][0]).toMatch(/qwen3-asr-worker\.js$/)
    expect(fork.mock.calls[0][2]).toMatchObject({ serviceName: 'Chatbox Speech Recognition' })
    const [child] = children
    const [firstId, secondId] = postedIds(child)
    expect(child.postMessage).toHaveBeenCalledWith({ type: 'transcribe', id: firstId, modelDir, wav })

    child.emit('message', { type: 'chunk', id: firstId, text: 'one' })
    child.emit('message', { type: 'done', id: firstId, text: 'one two' })
    child.emit('message', { type: 'error', id: secondId, message: 'decoder failed', text: 'three' })
    expect(await first).toBe('one two')
    await expect(second).rejects.toMatchObject({ message: 'decoder failed', code: 'failed', text: 'three' })
  })

  it('fails running requests with the text recognized so far when the process dies, then starts a new one', async () => {
    const running = transcribe()
    const queued = transcribe()
    const [child] = children
    const [runningId] = postedIds(child)
    child.emit('message', { type: 'chunk', id: runningId, text: '前面识别的文字' })
    child.emit('exit', 139)

    await expect(running).rejects.toMatchObject({ code: 'failed', text: '前面识别的文字' })
    await expect(queued).rejects.toMatchObject({ code: 'failed', text: '' })

    const next = transcribe()
    expect(fork).toHaveBeenCalledTimes(2)
    children[1].emit('message', { type: 'done', id: postedIds(children[1])[0], text: 'again' })
    expect(await next).toBe('again')
  })

  it('ends the process once idle and starts it again on the next request', async () => {
    const first = transcribe()
    const [child] = children
    child.emit('message', { type: 'done', id: postedIds(child)[0], text: 'one' })
    await first

    vi.advanceTimersByTime(QWEN3_ASR_IDLE_TIMEOUT_MS - 1)
    const second = transcribe()
    vi.advanceTimersByTime(QWEN3_ASR_IDLE_TIMEOUT_MS)
    expect(child.kill).not.toHaveBeenCalled()
    child.emit('message', { type: 'done', id: postedIds(child)[1], text: 'two' })
    await second

    vi.advanceTimersByTime(QWEN3_ASR_IDLE_TIMEOUT_MS)
    expect(child.kill).toHaveBeenCalledTimes(1)
    await vi.runAllTimersAsync()

    const third = transcribe()
    expect(fork).toHaveBeenCalledTimes(2)
    children[1].emit('message', { type: 'done', id: postedIds(children[1])[0], text: 'three' })
    expect(await third).toBe('three')
  })

  it('forwards a cancellation while the request is pending', async () => {
    const controller = new AbortController()
    const request = transcribe(controller.signal)
    const [child] = children
    const [id] = postedIds(child)
    controller.abort()
    expect(child.postMessage).toHaveBeenLastCalledWith({ type: 'cancel', id })
    expect(child.kill).not.toHaveBeenCalled()

    child.emit('message', { type: 'error', id, message: 'This operation was aborted', text: 'partial' })
    await expect(request).rejects.toMatchObject({ code: 'failed', text: 'partial' })
    const finished = new AbortController()
    const done = transcribe(finished.signal)
    child.emit('message', { type: 'done', id: postedIds(child)[1], text: 'done' })
    await done
    const calls = child.postMessage.mock.calls.length
    finished.abort()
    expect(child.postMessage).toHaveBeenCalledTimes(calls)
  })
})
