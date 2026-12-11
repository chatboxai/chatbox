import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, truncate, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ON_DEVICE_EMBEDDING_MODEL } from '../../shared/on-device-embedding'

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() } }))

import {
  downloadOnDeviceEmbeddingModel,
  getOnDeviceEmbeddingDirs,
  isOnDeviceEmbeddingInstalled,
  ON_DEVICE_EMBEDDING_FILES,
  ORT_RUNTIME_FILES,
  ORT_VERSION,
  onDeviceEmbeddingFiles,
  removeOnDeviceEmbeddingModel,
} from './model'

let root: string
let dirs: { modelDir: string; runtimeDir: string }

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'on-device-embedding-test-'))
  dirs = { modelDir: path.join(root, 'model'), runtimeDir: path.join(root, 'runtime') }
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** Sparse files with the expected sizes, standing in for a finished download. */
async function installFakeModel() {
  for (const file of onDeviceEmbeddingFiles(dirs)) {
    await mkdir(path.dirname(file.path), { recursive: true })
    await writeFile(file.path, '')
    await truncate(file.path, file.size)
  }
}

describe('model bundle', () => {
  it('keeps the advertised size equal to the files it downloads', () => {
    const total = [...ON_DEVICE_EMBEDDING_FILES, ...ORT_RUNTIME_FILES].reduce((sum, file) => sum + file.size, 0)
    expect(ON_DEVICE_EMBEDDING_MODEL.sizeBytes).toBe(total)
  })

  // The bundled loader only works with the WebAssembly module of the same release.
  it('downloads the runtime of the bundled onnxruntime-web release', async () => {
    const distDir = path.dirname(createRequire(import.meta.url).resolve('onnxruntime-web/ort-wasm-simd-threaded.wasm'))
    const { version } = JSON.parse(await readFile(path.join(distDir, '..', 'package.json'), 'utf8'))
    expect(version).toBe(ORT_VERSION)
    for (const file of ORT_RUNTIME_FILES) {
      const content = new Uint8Array(await readFile(path.join(distDir, file.name)))
      expect({
        name: file.name,
        size: content.byteLength,
        sha256: createHash('sha256').update(content).digest('hex'),
      }).toEqual(file)
    }
  })

  it('keeps each model version in its own folder, apart from the shared runtime', () => {
    const { modelDir, runtimeDir } = getOnDeviceEmbeddingDirs()
    expect(modelDir).toBe(path.join(os.tmpdir(), 'models', 'on-device', ON_DEVICE_EMBEDDING_MODEL.id))
    expect(runtimeDir).toBe(path.join(os.tmpdir(), 'models', `onnxruntime-web-${ORT_VERSION}`))
  })

  it('downloads the model at fixed revisions and the runtime from npm CDNs', () => {
    const urls = onDeviceEmbeddingFiles(dirs).map((file) => file.urls)
    expect(urls[0]).toEqual([
      'https://huggingface.co/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/onnx/model_quantized.onnx',
      'https://hf-mirror.com/Xenova/multilingual-e5-small/resolve/761b726dd34fb83930e26aab4e9ac3899aa1fa78/onnx/model_quantized.onnx',
      'https://modelscope.cn/api/v1/models/Xenova/multilingual-e5-small/repo?Revision=a68f91cc31363a52c34be8cd041f2cdb10c44017&FilePath=onnx/model_quantized.onnx',
    ])
    expect(urls.at(-1)).toEqual([
      'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.30.0/dist/ort-wasm-simd-threaded.mjs',
      'https://registry.npmmirror.com/onnxruntime-web/1.30.0/files/dist/ort-wasm-simd-threaded.mjs',
    ])
  })
})

describe('isOnDeviceEmbeddingInstalled', () => {
  it('needs both the model and the runtime', async () => {
    expect(await isOnDeviceEmbeddingInstalled(dirs)).toBe(false)
    await installFakeModel()
    expect(await isOnDeviceEmbeddingInstalled(dirs)).toBe(true)
    await rm(dirs.runtimeDir, { recursive: true })
    expect(await isOnDeviceEmbeddingInstalled(dirs)).toBe(false)
  })
})

describe('downloadOnDeviceEmbeddingModel', () => {
  it('tries each source after a checksum mismatch and leaves no partial file', async () => {
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL) => new Response('not the model'))
    await expect(downloadOnDeviceEmbeddingModel(fetchImpl, dirs, () => {})).rejects.toThrow(
      "Couldn't download the on-device embedding model (huggingface.co: checksum mismatch; hf-mirror.com: checksum mismatch; modelscope.cn: checksum mismatch)"
    )
    expect(await readdir(path.join(dirs.modelDir, 'onnx'))).toEqual([])
  })
})

describe('removeOnDeviceEmbeddingModel', () => {
  it('removes the model and its runtime', async () => {
    await installFakeModel()
    await removeOnDeviceEmbeddingModel(dirs)
    expect(await readdir(root)).toEqual([])
  })
})
