import path from 'node:path'
import { SystemSpeechError } from '@chatbox/core/domain/settings'
import { type UtilityProcess, utilityProcess } from 'electron'
import type { Qwen3AsrWorkerReply, Qwen3AsrWorkerRequest } from './qwen3-asr-worker'

/** Dictation pauses are usually shorter than this, and reloading the model takes seconds. */
export const QWEN3_ASR_IDLE_TIMEOUT_MS = 4 * 60_000

interface PendingTranscription {
  resolve: (text: string) => void
  reject: (error: SystemSpeechError) => void
  /** The text recognized so far. */
  text: string
}

interface Worker {
  child: UtilityProcess
  pending: Map<string, PendingTranscription>
  idleTimer?: ReturnType<typeof setTimeout>
}

let worker: Worker | undefined
let nextId = 0

/**
 * Qwen3-ASR runs in a utility process, so a native crash or running out of memory ends only that process, and
 * ending it when idle returns the model's memory.
 */
function startWorker(): Worker {
  const child = utilityProcess.fork(path.join(__dirname, 'qwen3-asr-worker.js'), [], {
    serviceName: 'Chatbox Speech Recognition',
  })
  const started: Worker = { child, pending: new Map() }
  child.on('message', (message: Qwen3AsrWorkerReply) => {
    const request = started.pending.get(message.id)
    if (!request) return
    if (message.type === 'chunk') {
      request.text = message.text
      return
    }
    started.pending.delete(message.id)
    if (message.type === 'done') request.resolve(message.text)
    else request.reject(new SystemSpeechError(message.message, 'failed', message.text))
    if (started.pending.size === 0) {
      started.idleTimer = setTimeout(() => stopQwen3AsrWorker(), QWEN3_ASR_IDLE_TIMEOUT_MS)
    }
  })
  child.on('exit', (code) => {
    if (worker === started) worker = undefined
    clearTimeout(started.idleTimer)
    for (const request of started.pending.values()) {
      request.reject(
        new SystemSpeechError(
          `The speech recognition process exited unexpectedly (code ${code})`,
          'failed',
          request.text
        )
      )
    }
    started.pending.clear()
  })
  return started
}

function post(target: Worker, message: Qwen3AsrWorkerRequest) {
  target.child.postMessage(message)
}

/**
 * Transcribes a 16 kHz mono WAV recording in the speech recognition process, starting it if needed. Failures, the
 * process exiting included, reject with a SystemSpeechError carrying the text recognized before them.
 */
export function transcribeQwen3AsrInWorker(modelDir: string, wav: Uint8Array, signal: AbortSignal) {
  worker ??= startWorker()
  const target = worker
  clearTimeout(target.idleTimer)
  const id = String(nextId++)
  return new Promise<string>((resolve, reject) => {
    target.pending.set(id, { resolve, reject, text: '' })
    post(target, { type: 'transcribe', id, modelDir, wav })
    signal.addEventListener('abort', () => {
      if (target.pending.has(id)) post(target, { type: 'cancel', id })
    })
  })
}

export function stopQwen3AsrWorker() {
  worker?.child.kill()
  worker = undefined
}
