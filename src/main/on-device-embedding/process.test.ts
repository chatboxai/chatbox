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

import { EMBEDDING_IDLE_TIMEOUT_MS, embedInWorker, stopEmbeddingWorker } from './process'

const dirs = { modelDir: '/models/e5', runtimeDir: '/models/ort' }

function embed(values = ['text'], signal?: AbortSignal) {
  return embedInWorker({ ...dirs, values, inputType: 'passage' }, signal)
}

function postedIds(child: FakeUtilityProcess) {
  return child.postMessage.mock.calls.filter(([message]) => message.type === 'embed').map(([message]) => message.id)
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
  stopEmbeddingWorker()
  await vi.runAllTimersAsync()
  vi.useRealTimers()
})

describe('embedInWorker', () => {
  it('starts one process on first use and resolves each request with its reply', async () => {
    expect(fork).not.toHaveBeenCalled()
    const first = embed(['a'])
    const second = embed(['b'])
    expect(fork).toHaveBeenCalledTimes(1)
    expect(fork.mock.calls[0][0]).toMatch(/on-device-embedding-worker\.js$/)
    expect(fork.mock.calls[0][2]).toMatchObject({ serviceName: 'Chatbox Local Embedding' })
    const [child] = children
    const [firstId, secondId] = postedIds(child)
    expect(child.postMessage).toHaveBeenCalledWith({
      type: 'embed',
      id: firstId,
      ...dirs,
      values: ['a'],
      inputType: 'passage',
    })
    child.emit('message', { type: 'done', id: firstId, embeddings: [[1, 0]], tokens: 4 })
    child.emit('message', { type: 'error', id: secondId, message: 'inference failed' })
    expect(await first).toEqual({ embeddings: [[1, 0]], tokens: 4 })
    await expect(second).rejects.toThrow('inference failed')
  })

  it('fails running requests when the process dies, then starts a new one', async () => {
    const running = embed()
    children[0].emit('exit', 139)
    await expect(running).rejects.toThrow('The on-device embedding process exited unexpectedly (code 139)')

    const next = embed()
    expect(fork).toHaveBeenCalledTimes(2)
    children[1].emit('message', { type: 'done', id: postedIds(children[1])[0], embeddings: [], tokens: 0 })
    await expect(next).resolves.toEqual({ embeddings: [], tokens: 0 })
  })

  it('ends the process once idle', async () => {
    const first = embed()
    const [child] = children
    child.emit('message', { type: 'done', id: postedIds(child)[0], embeddings: [], tokens: 0 })
    await first
    vi.advanceTimersByTime(EMBEDDING_IDLE_TIMEOUT_MS - 1)
    expect(child.kill).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(child.kill).toHaveBeenCalledTimes(1)
  })

  it('forwards a cancellation while the request is pending', async () => {
    const controller = new AbortController()
    const request = embed(['a'], controller.signal)
    const [child] = children
    const [id] = postedIds(child)
    controller.abort()
    expect(child.postMessage).toHaveBeenLastCalledWith({ type: 'cancel', id })
    child.emit('message', { type: 'error', id, message: 'The embedding was cancelled' })
    await expect(request).rejects.toThrow('The embedding was cancelled')
  })

  it('does not start work for a request that is already cancelled', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(embed(['a'], controller.signal)).rejects.toThrow('The embedding was cancelled')
    expect(fork).not.toHaveBeenCalled()
  })
})
