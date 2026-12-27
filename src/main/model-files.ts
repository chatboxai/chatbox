import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { Writable } from 'node:stream'
import type { FetchImplementation } from '../shared/request/request'

/** A file Chatbox downloads on demand, and the sources it tries in order. */
export interface ModelFile {
  /** Where the file is installed. */
  path: string
  size: number
  sha256: string
  urls: string[]
}

const HUGGING_FACE_HOSTS = ['https://huggingface.co', 'https://hf-mirror.com']

export function huggingFaceFileUrls(repo: string, revision: string, file: string) {
  return HUGGING_FACE_HOSTS.map((host) => `${host}/${repo}/resolve/${revision}/${file}`)
}

export function modelScopeFileUrl(repo: string, revision: string, file: string) {
  return `https://modelscope.cn/api/v1/models/${repo}/repo?Revision=${revision}&FilePath=${file}`
}

// An attempt that receives nothing for this long, headers or body, moves on to the next source.
const STALL_TIMEOUT_MS = 30_000

/** Whether every file is in place with its expected size. */
export async function areModelFilesInstalled(files: ModelFile[]) {
  const sizes = await Promise.all(
    files.map((file) =>
      stat(file.path).then(
        (info) => info.size,
        () => -1
      )
    )
  )
  return sizes.every((size, index) => size === files[index].size)
}

async function sha256OfFile(file: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

async function downloadFile(
  fetchImpl: FetchImplementation,
  file: ModelFile,
  onBytes: (bytes: number) => void
): Promise<string[]> {
  const errors: string[] = []
  for (const url of file.urls) {
    const partial = `${file.path}.part`
    let received = 0
    const controller = new AbortController()
    const watchStall = () =>
      setTimeout(() => controller.abort(new Error(`no data for ${STALL_TIMEOUT_MS / 1000} seconds`)), STALL_TIMEOUT_MS)
    let stallTimer = watchStall()
    try {
      const response = await fetchImpl(url, { signal: controller.signal })
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
      const hash = createHash('sha256')
      const output = Writable.toWeb(createWriteStream(partial))
      await response.body
        .pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, stream) {
              clearTimeout(stallTimer)
              stallTimer = watchStall()
              hash.update(chunk)
              received += chunk.byteLength
              onBytes(chunk.byteLength)
              stream.enqueue(chunk)
            },
          })
        )
        .pipeTo(output, { signal: controller.signal })
      if (hash.digest('hex') !== file.sha256) throw new Error('checksum mismatch')
      await rename(partial, file.path)
      return []
    } catch (error) {
      await rm(partial, { force: true })
      onBytes(-received)
      errors.push(`${new URL(url).host}: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      clearTimeout(stallTimer)
    }
  }
  return errors
}

/**
 * Downloads the files that are missing or damaged, verifying each against its checksum and trying its sources in
 * order. Progress goes from 0 to 1 and is reported when the whole percentage changes. A file that no source delivers
 * fails the download with `failure` and each source's error.
 */
export async function downloadModelFiles(
  fetchImpl: FetchImplementation,
  files: ModelFile[],
  onProgress: (fraction: number) => void,
  failure: string
) {
  const total = files.reduce((sum, file) => sum + file.size, 0)
  let done = 0
  let reportedPercent = -1
  const report = () => {
    const percent = Math.floor((done / total) * 100)
    if (percent === reportedPercent) return
    reportedPercent = percent
    onProgress(done / total)
  }
  for (const file of files) {
    const existing = await stat(file.path).catch(() => undefined)
    if (existing?.size === file.size && (await sha256OfFile(file.path)) === file.sha256) {
      done += file.size
      report()
      continue
    }
    // A damaged file stays missing if no source delivers it again, so it does not count as installed.
    if (existing) await rm(file.path, { force: true })
    await mkdir(path.dirname(file.path), { recursive: true })
    const errors = await downloadFile(fetchImpl, file, (bytes) => {
      done += bytes
      report()
    })
    if (errors.length) throw new Error(`${failure} (${errors.join('; ')})`)
  }
}
