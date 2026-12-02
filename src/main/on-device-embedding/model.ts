import { rm } from 'node:fs/promises'
import path from 'node:path'
import { app } from 'electron'
import { ON_DEVICE_EMBEDDING_MODEL, ON_DEVICE_PROVIDER_ID } from '../../shared/on-device-embedding'
import type { FetchImplementation } from '../../shared/request/request'
import {
  areModelFilesInstalled,
  downloadModelFiles,
  huggingFaceFileUrls,
  type ModelFile,
  modelScopeFileUrl,
} from '../model-files'

/** The INT8 ONNX export of intfloat/multilingual-e5-small (MIT), at the revision the model ID names. */
const MODEL_REPO = 'Xenova/multilingual-e5-small'
const MODEL_REVISION = '761b726dd34fb83930e26aab4e9ac3899aa1fa78'
const MODELSCOPE_REVISION = 'a68f91cc31363a52c34be8cd041f2cdb10c44017'
export const ON_DEVICE_EMBEDDING_FILES = [
  {
    name: 'onnx/model_quantized.onnx',
    size: 118_308_185,
    sha256: 'f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193',
  },
  {
    name: 'tokenizer.json',
    size: 17_082_730,
    sha256: '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39',
  },
  {
    name: 'tokenizer_config.json',
    size: 443,
    sha256: 'a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b',
  },
]

/**
 * The WebAssembly build of ONNX Runtime and its loader, which must come from the bundled onnxruntime-web release.
 * They are downloaded rather than packaged to keep the installer small.
 */
export const ORT_VERSION = '1.30.0'
const ORT_HOSTS = [
  `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist`,
  `https://registry.npmmirror.com/onnxruntime-web/${ORT_VERSION}/files/dist`,
]
export const ORT_RUNTIME_FILES = [
  {
    name: 'ort-wasm-simd-threaded.wasm',
    size: 14_239_897,
    sha256: '3398c10d07d229bd91b364548e130e0e51a8e5704b88c7c083ebbeb78842dee2',
  },
  {
    name: 'ort-wasm-simd-threaded.mjs',
    size: 24_381,
    sha256: 'e13f7f94fc51b4ca72b12faeb1ee95f4ace6dfbc8939bc718aabdc0a27c4299b',
  },
]

export interface OnDeviceEmbeddingDirs {
  modelDir: string
  runtimeDir: string
}

/** Knowledge bases, and so their embedding model, are unavailable on Windows on ARM. */
export function isOnDeviceEmbeddingPlatform() {
  return !(process.platform === 'win32' && process.arch === 'arm64')
}

export function getOnDeviceEmbeddingDirs(): OnDeviceEmbeddingDirs {
  const root = path.join(app.getPath('userData'), 'models')
  return {
    modelDir: path.join(root, ON_DEVICE_PROVIDER_ID, ON_DEVICE_EMBEDDING_MODEL.id),
    runtimeDir: path.join(root, `onnxruntime-web-${ORT_VERSION}`),
  }
}

export function onDeviceEmbeddingFiles({ modelDir, runtimeDir }: OnDeviceEmbeddingDirs): ModelFile[] {
  return [
    ...ON_DEVICE_EMBEDDING_FILES.map((file) => ({
      path: path.join(modelDir, file.name),
      size: file.size,
      sha256: file.sha256,
      urls: [
        ...huggingFaceFileUrls(MODEL_REPO, MODEL_REVISION, file.name),
        modelScopeFileUrl(MODEL_REPO, MODELSCOPE_REVISION, file.name),
      ],
    })),
    ...ORT_RUNTIME_FILES.map((file) => ({
      path: path.join(runtimeDir, file.name),
      size: file.size,
      sha256: file.sha256,
      urls: ORT_HOSTS.map((host) => `${host}/${file.name}`),
    })),
  ]
}

export function isOnDeviceEmbeddingInstalled(dirs: OnDeviceEmbeddingDirs) {
  return areModelFilesInstalled(onDeviceEmbeddingFiles(dirs))
}

export function downloadOnDeviceEmbeddingModel(
  fetchImpl: FetchImplementation,
  dirs: OnDeviceEmbeddingDirs,
  onProgress: (fraction: number) => void
) {
  return downloadModelFiles(
    fetchImpl,
    onDeviceEmbeddingFiles(dirs),
    onProgress,
    "Couldn't download the on-device embedding model"
  )
}

/** The runtime goes with the model, its only user. */
export async function removeOnDeviceEmbeddingModel({ modelDir, runtimeDir }: OnDeviceEmbeddingDirs) {
  await rm(modelDir, { recursive: true, force: true })
  await rm(runtimeDir, { recursive: true, force: true })
}
