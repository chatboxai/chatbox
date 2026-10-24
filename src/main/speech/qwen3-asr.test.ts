import { mkdir, mkdtemp, readdir, rm, truncate, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() } }))

import { downloadQwen3AsrModel, getQwen3AsrStatus, isQwen3AsrInstalled, QWEN3_ASR_FILES } from './qwen3-asr'

let modelDir: string

beforeEach(async () => {
  modelDir = await mkdtemp(path.join(os.tmpdir(), 'qwen3-asr-test-'))
})

afterEach(async () => {
  await rm(modelDir, { recursive: true, force: true })
})

/** Sparse files with the expected sizes, standing in for a finished download. */
async function installFakeModel() {
  for (const file of QWEN3_ASR_FILES) {
    const target = path.join(modelDir, file.name)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, '')
    await truncate(target, file.size)
  }
}

describe('getQwen3AsrStatus', () => {
  it('reports a missing model as needing a download', async () => {
    expect(await getQwen3AsrStatus(modelDir, 'zh-CN')).toEqual({
      engine: 'qwen3-asr',
      available: true,
      locale: 'zh-CN',
      localeSupported: true,
      assetsInstalled: false,
    })
  })

  it('reports an installed model as ready', async () => {
    await installFakeModel()
    expect(await getQwen3AsrStatus(modelDir, 'en-US')).toMatchObject({ localeSupported: true, assetsInstalled: true })
  })

  it('does not support languages outside the model', async () => {
    expect(await getQwen3AsrStatus(modelDir, 'nb-NO')).toMatchObject({ localeSupported: false })
  })
})

describe('isQwen3AsrInstalled', () => {
  it('treats a truncated file as not installed', async () => {
    await installFakeModel()
    await truncate(path.join(modelDir, 'decoder.int8.onnx'), 1024)
    expect(await isQwen3AsrInstalled(modelDir)).toBe(false)
  })
})

describe('downloadQwen3AsrModel', () => {
  it('skips files that are already complete', async () => {
    await installFakeModel()
    const fetchImpl = vi.fn()
    const progress: number[] = []
    await downloadQwen3AsrModel(fetchImpl, modelDir, (fraction) => progress.push(fraction))
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(progress.at(-1)).toBe(1)
  })

  it('tries the mirror after a checksum mismatch and leaves no partial file', async () => {
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL) => new Response('not the model'))
    const progress: number[] = []
    await expect(downloadQwen3AsrModel(fetchImpl, modelDir, (fraction) => progress.push(fraction))).rejects.toThrow(
      "Couldn't download the speech recognition model (huggingface.co: checksum mismatch; hf-mirror.com: checksum mismatch)"
    )
    expect(fetchImpl.mock.calls.map(([url]) => new URL(String(url)).host)).toEqual(['huggingface.co', 'hf-mirror.com'])
    expect(await readdir(modelDir)).toEqual([])
    expect(progress.every((fraction) => fraction < 0.01)).toBe(true)
  })

  it('reports progress only when the whole percentage changes', async () => {
    const decoder = QWEN3_ASR_FILES.find((file) => file.name === 'decoder.int8.onnx')
    if (!decoder) throw new Error('decoder missing')
    await installFakeModel()
    await rm(path.join(modelDir, decoder.name))
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              for (let i = 0; i < 1000; i++) controller.enqueue(new Uint8Array(64 * 1024))
              controller.close()
            },
          })
        )
    )
    const progress: number[] = []
    await expect(downloadQwen3AsrModel(fetchImpl, modelDir, (fraction) => progress.push(fraction))).rejects.toThrow(
      'checksum mismatch'
    )
    const percents = progress.map((fraction) => Math.floor(fraction * 100))
    expect(percents.every((percent, i) => i === 0 || percent !== percents[i - 1])).toBe(true)
    // The files before the decoder are complete; bytes from the failed decoder attempts are taken back out.
    const total = QWEN3_ASR_FILES.reduce((sum, file) => sum + file.size, 0)
    const before = Math.floor(((QWEN3_ASR_FILES[0].size + QWEN3_ASR_FILES[1].size) / total) * 100)
    expect(Math.max(...percents)).toBeGreaterThan(before)
    expect(percents.at(-1)).toBe(before)
  })

  it('moves on to the mirror when a host stops sending data', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const stalledBody = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(1024))
        },
      })
      const fetchImpl = vi.fn(async (url: RequestInfo | URL) =>
        new URL(String(url)).host === 'huggingface.co' ? new Response(stalledBody) : new Response('not the model')
      )
      const result = downloadQwen3AsrModel(fetchImpl, modelDir, () => {})
      const settled = result.catch((error: unknown) => error)
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1))
      await vi.advanceTimersByTimeAsync(30_000)
      expect(await settled).toEqual(
        new Error(
          "Couldn't download the speech recognition model (huggingface.co: no data for 30 seconds; hf-mirror.com: checksum mismatch)"
        )
      )
      expect(await readdir(modelDir)).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports HTTP errors from each host', async () => {
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL) => new Response(null, { status: 404 }))
    await expect(downloadQwen3AsrModel(fetchImpl, modelDir, () => {})).rejects.toThrow('huggingface.co: HTTP 404')
  })
})
