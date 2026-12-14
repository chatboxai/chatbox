/**
 * Entry of the utility process that runs the on-device embedding model, built separately from the main bundle.
 * Requests run one at a time in arrival order; a cancelled one stops before its next value.
 */
import { type Embedder, type EmbeddingInputType, loadEmbedder } from './embedder'

export type EmbeddingWorkerRequest =
  | {
      type: 'embed'
      id: string
      modelDir: string
      runtimeDir: string
      values: string[]
      inputType: EmbeddingInputType
    }
  | { type: 'cancel'; id: string }

export type EmbeddingWorkerReply =
  | { type: 'done'; id: string; embeddings: number[][]; tokens: number }
  | { type: 'error'; id: string; message: string }

const controllers = new Map<string, AbortController>()
let queue = Promise.resolve()
// The model stays loaded until the process exits; a failed load is tried again by the next request.
let embedder: Promise<Embedder> | undefined

function reply(message: EmbeddingWorkerReply) {
  process.parentPort.postMessage(message)
}

process.parentPort.on('message', ({ data }: { data: EmbeddingWorkerRequest }) => {
  if (data.type === 'cancel') {
    controllers.get(data.id)?.abort()
    return
  }
  const { id, modelDir, runtimeDir, values, inputType } = data
  const controller = new AbortController()
  controllers.set(id, controller)
  queue = queue.then(async () => {
    try {
      embedder ??= loadEmbedder(modelDir, runtimeDir)
      const loaded = await embedder.catch((error: unknown) => {
        embedder = undefined
        throw error
      })
      const embeddings: number[][] = []
      let tokens = 0
      for (const value of values) {
        if (controller.signal.aborted) throw new Error('The embedding was cancelled')
        const result = await loaded.embed(value, inputType)
        embeddings.push(result.vector)
        tokens += result.tokens
      }
      reply({ type: 'done', id, embeddings, tokens })
    } catch (error) {
      reply({ type: 'error', id, message: error instanceof Error ? error.message : String(error) })
    } finally {
      controllers.delete(id)
    }
  })
})
