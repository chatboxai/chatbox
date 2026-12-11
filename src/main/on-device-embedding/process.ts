import path from 'node:path'
import { type UtilityProcess, utilityProcess } from 'electron'
import type { EmbeddingInputType } from './embedder'
import type { EmbeddingWorkerReply, EmbeddingWorkerRequest } from './worker'

/** Indexing sends batches back to back, and loading the model takes a few seconds. */
export const EMBEDDING_IDLE_TIMEOUT_MS = 2 * 60_000

interface PendingEmbedding {
  resolve: (result: { embeddings: number[][]; tokens: number }) => void
  reject: (error: Error) => void
}

interface Worker {
  child: UtilityProcess
  pending: Map<string, PendingEmbedding>
  idleTimer?: ReturnType<typeof setTimeout>
}

let worker: Worker | undefined
let nextId = 0

const cancelled = () => new Error('The embedding was cancelled')

/**
 * The model runs in a utility process, so running out of memory ends only that process, and ending it when idle
 * returns the model's memory.
 */
function startWorker(): Worker {
  const child = utilityProcess.fork(path.join(__dirname, 'on-device-embedding-worker.js'), [], {
    serviceName: 'Chatbox Local Embedding',
  })
  const started: Worker = { child, pending: new Map() }
  child.on('message', (message: EmbeddingWorkerReply) => {
    const request = started.pending.get(message.id)
    if (!request) return
    started.pending.delete(message.id)
    if (message.type === 'done') request.resolve({ embeddings: message.embeddings, tokens: message.tokens })
    else request.reject(new Error(message.message))
    if (started.pending.size === 0) {
      started.idleTimer = setTimeout(() => stopEmbeddingWorker(), EMBEDDING_IDLE_TIMEOUT_MS)
    }
  })
  child.on('exit', (code) => {
    if (worker === started) worker = undefined
    clearTimeout(started.idleTimer)
    for (const request of started.pending.values()) {
      request.reject(new Error(`The on-device embedding process exited unexpectedly (code ${code})`))
    }
    started.pending.clear()
  })
  return started
}

function post(target: Worker, message: EmbeddingWorkerRequest) {
  target.child.postMessage(message)
}

/** Embeds the values in the embedding process, starting it if needed. */
export function embedInWorker(
  request: { modelDir: string; runtimeDir: string; values: string[]; inputType: EmbeddingInputType },
  signal?: AbortSignal
) {
  if (signal?.aborted) return Promise.reject(cancelled())
  worker ??= startWorker()
  const target = worker
  clearTimeout(target.idleTimer)
  const id = String(nextId++)
  return new Promise<{ embeddings: number[][]; tokens: number }>((resolve, reject) => {
    target.pending.set(id, { resolve, reject })
    post(target, { type: 'embed', id, ...request })
    signal?.addEventListener('abort', () => {
      if (target.pending.has(id)) post(target, { type: 'cancel', id })
    })
  })
}

export function stopEmbeddingWorker() {
  worker?.child.kill()
  worker = undefined
}
