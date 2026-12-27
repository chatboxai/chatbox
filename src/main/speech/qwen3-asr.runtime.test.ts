import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { loadOfflineRecognizer } from './qwen3-asr-recognizer'

function hasSherpaPlatformPackage() {
  try {
    createRequire(import.meta.url).resolve(`sherpa-onnx-${process.platform}-${process.arch}/package.json`)
    return true
  } catch {
    return false
  }
}

describe.skipIf(!hasSherpaPlatformPackage())('loadOfflineRecognizer with the real sherpa-onnx-node package', () => {
  it('gets the recognizer class', async () => {
    const OfflineRecognizer = await loadOfflineRecognizer()
    expect(typeof OfflineRecognizer.createAsync).toBe('function')
  })

  // Vitest adds named exports to CommonJS modules, while the built main process imports the package with Node's loader.
  it('reads the class where Node exposes it', () => {
    const script = `import('sherpa-onnx-node').then((m) =>
      console.log(JSON.stringify([typeof m.OfflineRecognizer, typeof m.default.OfflineRecognizer.createAsync])))`
    expect(JSON.parse(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' }))).toEqual([
      'undefined',
      'function',
    ])
  })
})
