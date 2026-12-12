/**
 * Entry of the utility process that runs Qwen3-ASR, built separately from the main bundle. Requests run one at a
 * time in arrival order; a cancelled one stops before its next chunk.
 */
import { SystemSpeechError } from '@chatbox/core/domain/settings'
import { transcribeWithQwen3Asr } from './qwen3-asr-recognizer'

export type Qwen3AsrWorkerRequest =
  | { type: 'transcribe'; id: string; modelDir: string; wav: Uint8Array }
  | { type: 'cancel'; id: string }

/** `chunk` carries the text recognized so far, so a request keeps it if the process dies. */
export type Qwen3AsrWorkerReply =
  | { type: 'chunk'; id: string; text: string }
  | { type: 'done'; id: string; text: string }
  | { type: 'error'; id: string; message: string; text: string }

const controllers = new Map<string, AbortController>()
let queue = Promise.resolve()

function reply(message: Qwen3AsrWorkerReply) {
  process.parentPort.postMessage(message)
}

process.parentPort.on('message', ({ data }: { data: Qwen3AsrWorkerRequest }) => {
  if (data.type === 'cancel') {
    controllers.get(data.id)?.abort()
    return
  }
  const { id, modelDir, wav } = data
  const controller = new AbortController()
  controllers.set(id, controller)
  queue = queue.then(async () => {
    try {
      const text = await transcribeWithQwen3Asr(modelDir, wav, controller.signal, (text) =>
        reply({ type: 'chunk', id, text })
      )
      reply({ type: 'done', id, text })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      reply({ type: 'error', id, message, text: error instanceof SystemSpeechError ? error.text : '' })
    } finally {
      controllers.delete(id)
    }
  })
})
