import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { downloadModelFiles, type ModelFile } from './model-files'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'model-files-test-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const sha256 = (content: Uint8Array) => createHash('sha256').update(content).digest('hex')

function modelFile(name: string, content: Uint8Array): ModelFile {
  return {
    path: path.join(dir, name),
    size: content.byteLength,
    sha256: sha256(content),
    urls: [`https://models.example/${name}`, `https://mirror.example/${name}`],
  }
}

const serve = (files: Record<string, Uint8Array<ArrayBuffer>>) =>
  vi.fn(async (url: RequestInfo | URL) => new Response(files[path.basename(new URL(String(url)).pathname)]))

describe('downloadModelFiles', () => {
  it('reuses files whose content matches', async () => {
    const content = new Uint8Array([1, 2, 3, 4])
    const file = modelFile('weights.bin', content)
    await writeFile(file.path, content)
    const fetchImpl = vi.fn()
    const progress: number[] = []
    await downloadModelFiles(fetchImpl, [file], (fraction) => progress.push(fraction), 'failed')
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(progress.at(-1)).toBe(1)
  })

  it('downloads again a file that was damaged without changing its size', async () => {
    const content = new Uint8Array([1, 2, 3, 4])
    const file = modelFile('weights.bin', content)
    await writeFile(file.path, new Uint8Array([1, 2, 3, 5]))
    const fetchImpl = serve({ 'weights.bin': content })
    await downloadModelFiles(fetchImpl, [file], () => {}, 'failed')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(new Uint8Array(await readFile(file.path))).toEqual(content)
  })

  it('removes a damaged file that cannot be downloaded again', async () => {
    const file = modelFile('weights.bin', new Uint8Array([1, 2, 3, 4]))
    await writeFile(file.path, new Uint8Array([1, 2, 3, 5]))
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL) => new Response(null, { status: 503 }))
    await expect(downloadModelFiles(fetchImpl, [file], () => {}, "Couldn't download")).rejects.toThrow(
      "Couldn't download (models.example: HTTP 503; mirror.example: HTTP 503)"
    )
    expect(await readdir(dir)).toEqual([])
  })

  it('reports progress only when the whole percentage changes, taking back bytes of failed attempts', async () => {
    const first = new Uint8Array(40 * 1024).fill(1)
    const second = new Uint8Array(60 * 1024).fill(2)
    const files = [modelFile('first.bin', first), modelFile('second.bin', second)]
    await writeFile(files[0].path, first)
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              for (let i = 0; i < 60; i++) controller.enqueue(new Uint8Array(1024))
              controller.close()
            },
          })
        )
    )
    const progress: number[] = []
    await expect(downloadModelFiles(fetchImpl, files, (fraction) => progress.push(fraction), 'failed')).rejects.toThrow(
      'checksum mismatch'
    )
    const percents = progress.map((fraction) => Math.floor(fraction * 100))
    expect(percents.every((percent, i) => i === 0 || percent !== percents[i - 1])).toBe(true)
    expect(Math.max(...percents)).toBe(100)
    expect(percents.at(-1)).toBe(40)
  })
})
