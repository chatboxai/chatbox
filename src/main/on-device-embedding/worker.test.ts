import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'

const embed = vi.hoisted(() => vi.fn())
const loadEmbedder = vi.hoisted(() => vi.fn(async () => ({ embed })))
vi.mock('./embedder', () => ({ loadEmbedder }))

const parentPort = Object.assign(new EventEmitter(), { postMessage: vi.fn() })
Object.defineProperty(process, 'parentPort', { value: parentPort, configurable: true })
await import('./worker')

function send(data: unknown) {
  parentPort.emit('message', { data })
}

const dirs = { modelDir: '/models/e5', runtimeDir: '/models/ort' }

it('reports a model that fails to load and loads it again for the next request', async () => {
  loadEmbedder.mockRejectedValueOnce(new Error('bad model'))
  embed.mockResolvedValue({ vector: [1], tokens: 3 })
  send({ type: 'embed', id: 'broken', ...dirs, values: ['x'], inputType: 'passage' })
  send({ type: 'embed', id: 'retry', ...dirs, values: ['x'], inputType: 'passage' })
  await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalledTimes(2))
  expect(loadEmbedder).toHaveBeenCalledTimes(2)
  expect(loadEmbedder).toHaveBeenCalledWith(dirs.modelDir, dirs.runtimeDir)
  expect(parentPort.postMessage.mock.calls.map(([message]) => message)).toEqual([
    { type: 'error', id: 'broken', message: 'bad model' },
    { type: 'done', id: 'retry', embeddings: [[1]], tokens: 3 },
  ])
})

it('keeps the loaded model, runs requests in order, and stops a cancelled one before its next value', async () => {
  parentPort.postMessage.mockClear()
  loadEmbedder.mockClear()
  const started: string[] = []
  let finishFirst = () => {}
  embed.mockImplementation(async (text: string, inputType: string) => {
    started.push(`${inputType}:${text}`)
    if (text === 'a1') {
      await new Promise<void>((resolve) => {
        finishFirst = resolve
      })
    }
    return { vector: [text.length], tokens: 3 }
  })
  send({ type: 'embed', id: 'first', ...dirs, values: ['a1', 'a2'], inputType: 'passage' })
  send({ type: 'embed', id: 'second', ...dirs, values: ['b1', 'b2'], inputType: 'query' })
  await vi.waitFor(() => expect(started).toEqual(['passage:a1']))
  send({ type: 'cancel', id: 'first' })
  finishFirst()
  await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalledTimes(2))

  expect(started).toEqual(['passage:a1', 'query:b1', 'query:b2'])
  expect(loadEmbedder).not.toHaveBeenCalled()
  expect(parentPort.postMessage.mock.calls.map(([message]) => message)).toEqual([
    { type: 'error', id: 'first', message: 'The embedding was cancelled' },
    { type: 'done', id: 'second', embeddings: [[2], [2]], tokens: 6 },
  ])
})
