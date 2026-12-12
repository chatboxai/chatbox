import path from 'node:path'
import { findSpeechLocale, type SystemSpeechStatus } from '@chatbox/core/domain/settings'
import { app } from 'electron'
import type { FetchImplementation } from '../../shared/request/request'
import {
  areModelFilesInstalled,
  downloadModelFiles,
  huggingFaceFileUrls,
  type ModelFile,
  modelScopeFileUrl,
} from '../model-files'

/** sherpa-onnx's int8 export of Qwen3-ASR 0.6B, identical to its `asr-models` GitHub release archive. */
const MODEL_ID = 'sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25'
const MODEL_REVISION = '68818b2313fe77bd06f6a7c5068ff3ef59d02b8a'
const MODELSCOPE_REPO = `jkman2023/${MODEL_ID}`
const MODELSCOPE_REVISION = 'fb4dfc8713d81f913e21042e4d66e5b5cc27dc8a'
export const QWEN3_ASR_FILES = [
  {
    name: 'conv_frontend.onnx',
    size: 44_148_281,
    sha256: 'd22dc4423e0940e49884e903d2ea2f7e5567c14fc1aed97e4e26d6b8f208ef9e',
  },
  {
    name: 'encoder.int8.onnx',
    size: 182_491_662,
    sha256: '60748d3e6744a57c9c91e1b17424a6c2990567e8adceb0783940c03ed98fa9d9',
  },
  {
    name: 'decoder.int8.onnx',
    size: 755_914_231,
    sha256: '4f6885be5959ae26af3089d38ee7972c5fafbeeb1cf8d5e76eab6d8b61ca5771',
  },
  {
    name: 'tokenizer/merges.txt',
    size: 1_671_853,
    sha256: '8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5',
  },
  {
    name: 'tokenizer/tokenizer_config.json',
    size: 12_487,
    sha256: '4942d005604266809309cabc9f4e9cb89ce855d59b14681fdc0e1cc62ea26c4c',
  },
  {
    name: 'tokenizer/vocab.json',
    size: 2_776_833,
    sha256: 'ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910',
  },
]

/** Languages Qwen3-ASR recognizes; it detects the spoken one itself. */
const QWEN3_ASR_LANGUAGES =
  'zh en yue ar de fr es pt id it ko ru th vi ja tr hi ms nl sv da fi pl cs fil fa el hu mk ro'.split(' ')

/** Windows x64 has no system recognizer that keeps audio on the device, so Chatbox runs Qwen3-ASR itself. */
export function isQwen3AsrPlatform() {
  return process.platform === 'win32' && process.arch === 'x64'
}

/** Whether the package ships sherpa-onnx's Windows addon. Resolving it does not load the library. */
export function isQwen3AsrRuntimeInstalled() {
  try {
    require.resolve('sherpa-onnx-win-x64/package.json')
    return true
  } catch {
    return false
  }
}

export function getQwen3AsrModelDir() {
  return path.join(app.getPath('userData'), 'models', MODEL_ID)
}

export function isQwen3AsrInstalled(modelDir: string) {
  return areModelFilesInstalled(modelFiles(modelDir))
}

export async function getQwen3AsrStatus(modelDir: string, locale: string): Promise<SystemSpeechStatus> {
  return {
    engine: 'qwen3-asr',
    available: true,
    locale,
    localeSupported: findSpeechLocale(locale, QWEN3_ASR_LANGUAGES) !== undefined,
    assetsInstalled: await isQwen3AsrInstalled(modelDir),
  }
}

function modelFiles(modelDir: string): ModelFile[] {
  return QWEN3_ASR_FILES.map((file) => ({
    path: path.join(modelDir, file.name),
    size: file.size,
    sha256: file.sha256,
    urls: [
      ...huggingFaceFileUrls(`csukuangfj2/${MODEL_ID}`, MODEL_REVISION, file.name),
      modelScopeFileUrl(MODELSCOPE_REPO, MODELSCOPE_REVISION, file.name),
    ],
  }))
}

/**
 * Downloads the files that are missing, verifying each against its checksum. Progress goes from 0 to 1 and is
 * reported when the whole percentage changes.
 */
export function downloadQwen3AsrModel(
  fetchImpl: FetchImplementation,
  modelDir: string,
  onProgress: (fraction: number) => void
) {
  return downloadModelFiles(
    fetchImpl,
    modelFiles(modelDir),
    onProgress,
    "Couldn't download the speech recognition model"
  )
}
