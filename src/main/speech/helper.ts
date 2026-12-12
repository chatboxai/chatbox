import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { SystemSpeechErrorCode } from '@chatbox/core/domain/settings'
import { app } from 'electron'

export type SpeechHelperLine = Record<string, unknown>

export class SpeechHelperError extends Error {
  constructor(
    message: string,
    public readonly code: SystemSpeechErrorCode,
    /** What was recognized before the failure. */
    public readonly text = ''
  ) {
    super(message)
  }
}

/** The bundled `chatbox-speech` binary on macOS, or undefined where on-device recognition is not shipped. */
export function getSpeechHelperPath(): string | undefined {
  if (process.platform !== 'darwin') return undefined
  const helperPath = app.isPackaged
    ? path.join(process.resourcesPath, 'speech', 'chatbox-speech')
    : path.join(process.cwd(), 'native', 'macos-speech', 'build', 'chatbox-speech')
  return existsSync(helperPath) ? helperPath : undefined
}

function toErrorCode(code: unknown): SystemSpeechErrorCode {
  return code === 'unsupported' || code === 'permission-denied' ? code : 'failed'
}

/**
 * Runs one helper command. Each stdout line is a JSON object; the last one without `partial` is the result, and a
 * line with `error` turns into a SpeechHelperError. The process is killed on timeout or abort. Every failure carries
 * the result's text once it has arrived, otherwise the text of the latest `partial` line.
 */
export function runSpeechHelper(
  helperPath: string,
  args: string[],
  options: { timeoutMs: number; signal?: AbortSignal; onLine?: (line: SpeechHelperLine) => void }
): Promise<SpeechHelperLine> {
  // An abort that happened before this call (e.g. while the WAV was written) has no event left to deliver.
  if (options.signal?.aborted) return Promise.reject(new SpeechHelperError('Speech recognition was canceled', 'failed'))
  return new Promise((resolve, reject) => {
    const child = spawn(helperPath, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let settled = false
    let pending = ''
    let stderr = ''
    let last: SpeechHelperLine | undefined
    let recognized = ''

    const settle = (error: Error | undefined, value?: SpeechHelperLine) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      if (error) {
        child.kill()
        reject(error)
      } else {
        resolve(value ?? {})
      }
    }
    const fail = (message: string, code: SystemSpeechErrorCode) =>
      settle(new SpeechHelperError(message, code, typeof last?.text === 'string' ? last.text : recognized))
    const onAbort = () => fail('Speech recognition was canceled', 'failed')
    const timer = setTimeout(() => fail('Speech recognition timed out', 'timeout'), options.timeoutMs)
    options.signal?.addEventListener('abort', onAbort, { once: true })

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      pending += chunk
      for (let index = pending.indexOf('\n'); index >= 0; index = pending.indexOf('\n')) {
        const raw = pending.slice(0, index).trim()
        pending = pending.slice(index + 1)
        if (!raw) continue
        let line: SpeechHelperLine
        try {
          line = JSON.parse(raw) as SpeechHelperLine
        } catch {
          fail(`Unexpected speech helper output: ${raw.slice(0, 200)}`, 'failed')
          return
        }
        // A `partial` line only reports progress, so it never stands in for the result.
        if (typeof line.partial === 'string') recognized = line.partial
        else last = line
        options.onLine?.(line)
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', (error) => fail(error.message, 'failed'))
    child.on('close', (code) => {
      if (last && typeof last.error === 'string') {
        fail(last.error, toErrorCode(last.code))
      } else if (code !== 0 || !last) {
        fail(stderr.trim() || `Speech helper exited with code ${code}`, 'failed')
      } else {
        settle(undefined, last)
      }
    })
  })
}
