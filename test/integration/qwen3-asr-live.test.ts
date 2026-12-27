/**
 * Opt-in round trip through the Windows Qwen3-ASR engine: downloads the model with the app's checksums, then
 * transcribes sherpa-onnx's sample recordings with the native addon of the host platform.
 *
 * Required environment:
 * RUN_QWEN3_ASR_LIVE=1
 * QWEN3_ASR_MODEL_DIR=/path/to/cache   # about 1 GB; reused across runs
 *
 * Run:
 * RUN_QWEN3_ASR_LIVE=1 QWEN3_ASR_MODEL_DIR=... pnpm exec vitest run test/integration/qwen3-asr-live.test.ts
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() } }))

import { downloadQwen3AsrModel, isQwen3AsrInstalled } from '../../src/main/speech/qwen3-asr'
import { transcribeWithQwen3Asr } from '../../src/main/speech/qwen3-asr-recognizer'

const modelDir = process.env.QWEN3_ASR_MODEL_DIR ?? ''
const shouldRun = process.env.RUN_QWEN3_ASR_LIVE === '1' && Boolean(modelDir)

async function sample(name: string) {
  const file = path.join(modelDir, 'samples', name)
  const cached = await readFile(file).catch(() => undefined)
  if (cached) return new Uint8Array(cached)
  const response = await fetch(
    `https://huggingface.co/csukuangfj2/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25/resolve/main/test_wavs/${name}`
  )
  const bytes = new Uint8Array(await response.arrayBuffer())
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, bytes)
  return bytes
}

describe.skipIf(!shouldRun)('Qwen3-ASR live', () => {
  it('downloads and verifies the model', { timeout: 30 * 60_000 }, async () => {
    await downloadQwen3AsrModel(fetch, modelDir, () => {})
    expect(await isQwen3AsrInstalled(modelDir)).toBe(true)
  })

  it('transcribes a short recording', { timeout: 120_000 }, async () => {
    const text = await transcribeWithQwen3Asr(modelDir, await sample('fr1.wav'), new AbortController().signal)
    expect(text).toMatch(/moi sommes allés à Paris/)
  })

  it('transcribes a recording longer than the decoder context in chunks', { timeout: 300_000 }, async () => {
    const text = await transcribeWithQwen3Asr(modelDir, await sample('qiqiu1.wav'), new AbortController().signal)
    // The 51-second song would come back empty or truncated if decoded in one pass.
    expect(text).toMatch(/白的/)
    expect(text).toMatch(/飞/)
    expect(text.length).toBeGreaterThan(80)
  })
})
