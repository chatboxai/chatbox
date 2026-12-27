import os from 'node:os'
import path from 'node:path'
import { SystemSpeechError, UNSPACED_SCRIPT } from '@chatbox/core/domain/settings'
import { decodePcm16MonoWav, splitAtQuietPoints } from './audio'

const SAMPLE_RATE = 16_000
const CHUNK_SECONDS = { minSeconds: 12, maxSeconds: 20 }
// The decoder holds at most 512 tokens of prompt, audio (about 13 per second) and transcript, so a chunk's
// transcript gets what the prompt and the longest chunk's audio leave.
const PROMPT_TOKENS = 32
export const QWEN3_ASR_MAX_NEW_TOKENS = 512 - PROMPT_TOKENS - Math.ceil(CHUNK_SECONDS.maxSeconds * 13)

type Recognizer = import('sherpa-onnx-node').OfflineRecognizer

/**
 * Loaded on demand: the native addon only ships for the platforms that use it. The package is CommonJS and Node's
 * named-export detection misses `OfflineRecognizer`, so it is read from the module object.
 */
export async function loadOfflineRecognizer() {
  return (await import('sherpa-onnx-node')).default.OfflineRecognizer
}

let recognizer: Promise<Recognizer> | undefined

/**
 * The model takes about 1.5 GB of memory, so it is loaded on first use. sherpa-onnx frees a recognizer only when
 * it is garbage collected, so the one instance stays loaded until the speech recognition process exits.
 */
function getRecognizer(modelDir: string): Promise<Recognizer> {
  if (!recognizer) {
    recognizer = loadOfflineRecognizer().then((OfflineRecognizer) =>
      OfflineRecognizer.createAsync({
        modelConfig: {
          qwen3Asr: {
            convFrontend: path.join(modelDir, 'conv_frontend.onnx'),
            encoder: path.join(modelDir, 'encoder.int8.onnx'),
            decoder: path.join(modelDir, 'decoder.int8.onnx'),
            tokenizer: path.join(modelDir, 'tokenizer'),
            maxNewTokens: QWEN3_ASR_MAX_NEW_TOKENS,
          },
          numThreads: Math.min(4, os.availableParallelism()),
          provider: 'cpu',
        },
      })
    )
    recognizer.catch(() => {
      recognizer = undefined
    })
  }
  return recognizer
}

/**
 * Transcribes a 16 kHz mono WAV recording, decoding chunks short enough for the decoder's context and reporting the
 * text so far after each one. A chunk that fails rejects with a SystemSpeechError carrying the text of the chunks
 * decoded before it.
 */
export async function transcribeWithQwen3Asr(
  modelDir: string,
  wav: Uint8Array,
  signal: AbortSignal,
  onChunk: (text: string) => void = () => {}
) {
  const wave = decodePcm16MonoWav(wav)
  if (wave.sampleRate !== SAMPLE_RATE) throw new Error(`Unexpected sample rate ${wave.sampleRate}`)
  const model = await getRecognizer(modelDir)
  const texts: string[] = []
  try {
    for (const samples of splitAtQuietPoints(wave.samples, SAMPLE_RATE, CHUNK_SECONDS)) {
      signal.throwIfAborted()
      const stream = model.createStream()
      stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE })
      const result = await model.decodeAsync(stream)
      texts.push(result.text.trim())
      onChunk(joinTranscripts(texts))
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new SystemSpeechError(message, 'failed', joinTranscripts(texts))
  }
  return joinTranscripts(texts)
}

/** Joins chunk transcripts with a space, except where both sides are in a script written without spaces. */
export function joinTranscripts(texts: string[]) {
  let joined = ''
  for (const text of texts) {
    if (!text) continue
    joined += !joined || UNSPACED_SCRIPT.test(joined.at(-1) ?? '') || UNSPACED_SCRIPT.test(text[0]) ? text : ` ${text}`
  }
  return joined
}
