import { setTimeout } from 'node:timers/promises'
import { APICallError, type EmbeddingModel, embedMany } from 'ai'
import { ApiError, NetworkError } from '../shared/models/errors'

const EMBEDDING_MAX_RETRIES = 2
const EMBEDDING_RETRY_DELAY_MS = 1000
const DEFAULT_EMBEDDING_BATCH_TIMEOUT_MS = 60_000

export class EmbeddingTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Embedding request timed out after ${timeoutMs / 1000} seconds`)
    this.name = 'EmbeddingTimeoutError'
  }
}

function toAbortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) {
    return signal.reason
  }
  return new Error('Embedding request aborted')
}

export function isTransientEmbeddingError(error: unknown): boolean {
  if (error instanceof NetworkError) {
    return true
  }
  if (APICallError.isInstance(error)) {
    const statusCode = error.statusCode
    return statusCode === 429 || (statusCode !== undefined && statusCode >= 500 && statusCode < 600)
  }
  if (error instanceof ApiError) {
    const statusCode = error.statusCode
    return statusCode === 429 || (statusCode !== undefined && statusCode >= 500 && statusCode < 600)
  }
  if (error && typeof error === 'object' && 'statusCode' in error) {
    const statusCode = (error as { statusCode?: unknown }).statusCode
    return typeof statusCode === 'number' && (statusCode === 429 || (statusCode >= 500 && statusCode < 600))
  }
  return false
}

export async function embedManyWithRetry(
  model: EmbeddingModel,
  values: string[],
  options?: {
    timeoutMs?: number
    abortSignal?: AbortSignal
    providerOptions?: Parameters<typeof embedMany>[0]['providerOptions']
    onRetry?: (attempt: number, maxRetries: number, error: unknown) => void
  }
) {
  let attempt = 0
  const timeoutMs = options?.timeoutMs ?? DEFAULT_EMBEDDING_BATCH_TIMEOUT_MS
  const deadline = Date.now() + timeoutMs
  const externalSignal = options?.abortSignal

  while (true) {
    if (externalSignal?.aborted) {
      throw toAbortError(externalSignal)
    }
    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) {
      throw new EmbeddingTimeoutError(timeoutMs)
    }

    const abortController = new AbortController()
    let timeoutId: ReturnType<typeof globalThis.setTimeout> | undefined
    let onExternalAbort: (() => void) | undefined

    try {
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timeoutId = globalThis.setTimeout(() => {
          abortController.abort()
          reject(new EmbeddingTimeoutError(timeoutMs))
        }, remainingMs)
      })
      const racers: Array<Promise<Awaited<ReturnType<typeof embedMany>>>> = [
        embedMany({
          model,
          values,
          providerOptions: options?.providerOptions,
          maxRetries: 0,
          abortSignal: abortController.signal,
        }),
        timeoutPromise,
      ]
      if (externalSignal) {
        racers.push(
          new Promise<never>((_resolve, reject) => {
            onExternalAbort = () => {
              abortController.abort(externalSignal.reason)
              reject(toAbortError(externalSignal))
            }
            if (externalSignal.aborted) {
              onExternalAbort()
              return
            }
            externalSignal.addEventListener('abort', onExternalAbort, { once: true })
          })
        )
      }

      try {
        return await Promise.race(racers)
      } finally {
        if (externalSignal && onExternalAbort) {
          externalSignal.removeEventListener('abort', onExternalAbort)
        }
        if (timeoutId !== undefined) {
          globalThis.clearTimeout(timeoutId)
          timeoutId = undefined
        }
      }
    } catch (error) {
      if (externalSignal?.aborted) {
        throw toAbortError(externalSignal)
      }
      if (error instanceof EmbeddingTimeoutError) {
        throw error
      }
      attempt += 1
      if (attempt > EMBEDDING_MAX_RETRIES || !isTransientEmbeddingError(error)) {
        throw error
      }
      options?.onRetry?.(attempt, EMBEDDING_MAX_RETRIES, error)
      const retryDelayMs = EMBEDDING_RETRY_DELAY_MS * attempt
      if (Date.now() + retryDelayMs >= deadline) {
        throw new EmbeddingTimeoutError(timeoutMs)
      }
      try {
        await setTimeout(retryDelayMs, undefined, externalSignal ? { signal: externalSignal } : undefined)
      } catch (sleepError) {
        if (externalSignal?.aborted) {
          throw toAbortError(externalSignal)
        }
        throw sleepError
      }
    }
  }
}
