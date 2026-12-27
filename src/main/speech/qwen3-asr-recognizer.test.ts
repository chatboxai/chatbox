import { describe, expect, it, vi } from 'vitest'

const sherpa = vi.hoisted(() => ({ createAsync: vi.fn(), decodedLengths: [] as number[], failingChunk: 0 }))
vi.mock('sherpa-onnx-node', () => ({
  default: {
    OfflineRecognizer: {
      createAsync: sherpa.createAsync.mockImplementation(() => {
        let length = 0
        return Promise.resolve({
          createStream: () => ({
            acceptWaveform: ({ samples }: { samples: Float32Array }) => {
              length = samples.length
            },
          }),
          decodeAsync: () => {
            sherpa.decodedLengths.push(length)
            if (sherpa.decodedLengths.length === sherpa.failingChunk) return Promise.reject(new Error('decoder failed'))
            return Promise.resolve({ text: ` chunk${sherpa.decodedLengths.length} ` })
          },
        })
      }),
    },
  },
}))

import { SystemSpeechError } from '@chatbox/core/domain/settings'
import { joinTranscripts, QWEN3_ASR_MAX_NEW_TOKENS, transcribeWithQwen3Asr } from './qwen3-asr-recognizer'

const modelDir = '/models/qwen3-asr'

/** A 16 kHz mono WAV of silence. */
function silentWav(seconds: number) {
  const samples = seconds * 16_000
  const view = new DataView(new ArrayBuffer(44 + samples * 2))
  new TextEncoder().encodeInto('RIFF', new Uint8Array(view.buffer, 0))
  view.setUint32(4, 36 + samples * 2, true)
  new TextEncoder().encodeInto('WAVEfmt ', new Uint8Array(view.buffer, 8))
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 16_000, true)
  view.setUint32(28, 32_000, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  new TextEncoder().encodeInto('data', new Uint8Array(view.buffer, 36))
  view.setUint32(40, samples * 2, true)
  return new Uint8Array(view.buffer)
}

describe('transcribeWithQwen3Asr', () => {
  it('decodes chunks within the decoder budget with one recognizer', async () => {
    expect(await transcribeWithQwen3Asr(modelDir, silentWav(30), new AbortController().signal)).toBe('chunk1 chunk2')
    expect(await transcribeWithQwen3Asr(modelDir, silentWav(1), new AbortController().signal)).toBe('chunk3')
    expect(sherpa.createAsync).toHaveBeenCalledTimes(1)
    const { maxNewTokens } = sherpa.createAsync.mock.calls[0][0].modelConfig.qwen3Asr
    expect(maxNewTokens).toBe(QWEN3_ASR_MAX_NEW_TOKENS)
    const longestChunkSeconds = Math.max(...sherpa.decodedLengths) / 16_000
    expect(maxNewTokens + Math.ceil(longestChunkSeconds * 13)).toBeLessThan(512)
  })

  it('keeps the text of the chunks decoded before a failing one', async () => {
    sherpa.decodedLengths.length = 0
    sherpa.failingChunk = 3
    try {
      const error = await transcribeWithQwen3Asr(modelDir, silentWav(50), new AbortController().signal).catch(
        (e: unknown) => e
      )
      expect(error).toBeInstanceOf(SystemSpeechError)
      expect(error).toMatchObject({ message: 'decoder failed', code: 'failed', text: 'chunk1 chunk2' })
    } finally {
      sherpa.failingChunk = 0
    }
  })

  it('reports the text so far after each chunk and stops before the next chunk once cancelled', async () => {
    sherpa.decodedLengths.length = 0
    const controller = new AbortController()
    const reported: string[] = []
    const error = await transcribeWithQwen3Asr(modelDir, silentWav(50), controller.signal, (text) => {
      reported.push(text)
      if (reported.length === 2) controller.abort()
    }).catch((e: unknown) => e)
    expect(reported).toEqual(['chunk1', 'chunk1 chunk2'])
    expect(error).toMatchObject({ code: 'failed', text: 'chunk1 chunk2' })
  })
})

describe('joinTranscripts', () => {
  it('joins spaced scripts with a space and unspaced scripts directly', () => {
    expect(joinTranscripts(['Hello there.', 'How are you?'])).toBe('Hello there. How are you?')
    expect(joinTranscripts(['今天天气很好，', '我们出去走走。'])).toBe('今天天气很好，我们出去走走。')
    expect(joinTranscripts(['我在用 Chatbox', '写代码'])).toBe('我在用 Chatbox写代码')
    expect(joinTranscripts(['', 'one', '', 'two'])).toBe('one two')
    expect(joinTranscripts([])).toBe('')
  })
})
