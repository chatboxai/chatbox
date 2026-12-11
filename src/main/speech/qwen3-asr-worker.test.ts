import { EventEmitter } from 'node:events'
import { SystemSpeechError } from '@chatbox/core/domain/settings'
import { expect, it, vi } from 'vitest'

const transcribe = vi.hoisted(() => vi.fn())
vi.mock('./qwen3-asr-recognizer', () => ({ transcribeWithQwen3Asr: transcribe }))

const parentPort = Object.assign(new EventEmitter(), { postMessage: vi.fn() })
Object.defineProperty(process, 'parentPort', { value: parentPort, configurable: true })
await import('./qwen3-asr-worker')

function send(data: unknown) {
  parentPort.emit('message', { data })
}

it('runs requests one at a time, reporting each chunk, and stops a cancelled one before its next chunk', async () => {
  const started: string[] = []
  let finishFirst = () => {}
  transcribe.mockImplementation(
    async (_dir: string, wav: Uint8Array, signal: AbortSignal, onChunk: (text: string) => void) => {
      const name = String(wav[0])
      started.push(name)
      onChunk(`${name}-a`)
      if (name === '1') {
        await new Promise<void>((resolve) => {
          finishFirst = resolve
        })
      }
      if (signal.aborted) throw new SystemSpeechError('This operation was aborted', 'failed', `${name}-a`)
      return `${name}-a ${name}-b`
    }
  )
  send({ type: 'transcribe', id: 'first', modelDir: '/models', wav: new Uint8Array([1]) })
  send({ type: 'transcribe', id: 'second', modelDir: '/models', wav: new Uint8Array([2]) })
  await vi.waitFor(() => expect(started).toEqual(['1']))
  send({ type: 'cancel', id: 'first' })
  finishFirst()
  await vi.waitFor(() => expect(parentPort.postMessage).toHaveBeenCalledTimes(4))

  expect(started).toEqual(['1', '2'])
  expect(parentPort.postMessage.mock.calls.map(([message]) => message)).toEqual([
    { type: 'chunk', id: 'first', text: '1-a' },
    { type: 'error', id: 'first', message: 'This operation was aborted', text: '1-a' },
    { type: 'chunk', id: 'second', text: '2-a' },
    { type: 'done', id: 'second', text: '2-a 2-b' },
  ])
})
