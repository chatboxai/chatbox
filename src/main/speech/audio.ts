/** Reads a 16-bit PCM mono WAV file, such as the recordings voice input produces, as samples in [-1, 1]. */
export function decodePcm16MonoWav(wav: Uint8Array): { samples: Float32Array; sampleRate: number } {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
  const ascii = (offset: number) => String.fromCharCode(...wav.subarray(offset, offset + 4))
  if (wav.byteLength < 12 || ascii(0) !== 'RIFF' || ascii(8) !== 'WAVE') throw new Error('Not a WAV file')
  let sampleRate: number | undefined
  for (let offset = 12; offset + 8 <= wav.byteLength; ) {
    const id = ascii(offset)
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8
    if (id === 'fmt ') {
      const format = view.getUint16(body, true)
      const channels = view.getUint16(body + 2, true)
      const bits = view.getUint16(body + 14, true)
      if (format !== 1 || channels !== 1 || bits !== 16) throw new Error('Expected 16-bit PCM mono audio')
      sampleRate = view.getUint32(body + 4, true)
    } else if (id === 'data') {
      if (sampleRate === undefined) throw new Error('WAV data comes before its format')
      const count = Math.floor(Math.min(size, wav.byteLength - body) / 2)
      const samples = new Float32Array(count)
      for (let i = 0; i < count; i++) samples[i] = view.getInt16(body + i * 2, true) / 0x8000
      return { samples, sampleRate }
    }
    // Chunks are padded to an even length.
    offset = body + size + (size % 2)
  }
  throw new Error('WAV file has no audio data')
}

const WINDOW_SECONDS = 0.1
const MIN_TAIL_SECONDS = 2

/**
 * Splits mono samples into chunks of at most `maxSeconds`, cutting each one at the quietest 100 ms window after
 * `minSeconds` so a cut rarely lands inside a word. The search stops two seconds before the end, so no chunk is a
 * short tail, which models tend to fill with made-up words.
 */
export function splitAtQuietPoints(
  samples: Float32Array,
  sampleRate: number,
  { minSeconds, maxSeconds }: { minSeconds: number; maxSeconds: number }
): Float32Array[] {
  const window = Math.round(WINDOW_SECONDS * sampleRate)
  const maxLength = Math.round(maxSeconds * sampleRate)
  const minLength = Math.round(minSeconds * sampleRate)
  const minTailLength = Math.round(MIN_TAIL_SECONDS * sampleRate)
  const chunks: Float32Array[] = []
  let start = 0
  while (samples.length - start > maxLength) {
    const end = Math.min(start + maxLength, samples.length - minTailLength)
    let cut = end
    let quietest = Number.POSITIVE_INFINITY
    for (let offset = start + minLength; offset + window <= end; offset += window) {
      let energy = 0
      for (let i = offset; i < offset + window; i++) energy += samples[i] * samples[i]
      if (energy < quietest) {
        quietest = energy
        cut = offset + Math.floor(window / 2)
      }
    }
    chunks.push(samples.subarray(start, cut))
    start = cut
  }
  chunks.push(samples.subarray(start))
  return chunks
}
