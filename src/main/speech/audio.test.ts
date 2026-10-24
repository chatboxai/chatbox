import { describe, expect, it } from 'vitest'
import { decodePcm16MonoWav, splitAtQuietPoints } from './audio'

const RATE = 1000

function tone(seconds: number, quietRanges: Array<[number, number]> = []) {
  const samples = new Float32Array(seconds * RATE).fill(0.5)
  for (const [from, to] of quietRanges) samples.fill(0, from * RATE, to * RATE)
  return samples
}

describe('splitAtQuietPoints', () => {
  it('keeps audio within the limit as one chunk', () => {
    const samples = tone(20)
    const chunks = splitAtQuietPoints(samples, RATE, { minSeconds: 12, maxSeconds: 20 })
    expect(chunks).toHaveLength(1)
    expect(chunks[0]).toHaveLength(samples.length)
  })

  it('cuts at the quietest point between the minimum and maximum length', () => {
    const chunks = splitAtQuietPoints(tone(30, [[15, 15.2]]), RATE, { minSeconds: 12, maxSeconds: 20 })
    expect(chunks.map((chunk) => chunk.length)).toEqual([15_050, 14_950])
  })

  it('ignores quiet points before the minimum length', () => {
    const chunks = splitAtQuietPoints(tone(30, [[5, 6]]), RATE, { minSeconds: 12, maxSeconds: 20 })
    expect(chunks[0].length).toBeGreaterThanOrEqual(12_000)
    expect(chunks[0].length).toBeLessThanOrEqual(20_000)
  })

  it('skips quiet points that would leave a short tail', () => {
    const samples = tone(21, [
      [16, 16.08],
      [19.8, 19.9],
    ])
    const chunks = splitAtQuietPoints(samples, RATE, { minSeconds: 12, maxSeconds: 20 })
    expect(chunks.map((chunk) => chunk.length)).toEqual([16_050, 4_950])
  })

  it('covers every sample exactly once over several chunks', () => {
    const samples = tone(59, [
      [14, 14.3],
      [31, 31.5],
      [47, 47.2],
    ])
    const chunks = splitAtQuietPoints(samples, RATE, { minSeconds: 12, maxSeconds: 20 })
    expect(chunks.length).toBe(4)
    expect(chunks.reduce((total, chunk) => total + chunk.length, 0)).toBe(samples.length)
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(20_000)
  })
})

/** A 16 kHz 16-bit PCM mono WAV file, laid out like the recordings voice input sends. */
function encodeWav(values: number[]) {
  const view = new DataView(new ArrayBuffer(44 + values.length * 2))
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
  }
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + values.length * 2, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 16_000, true)
  view.setUint32(28, 32_000, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  ascii(36, 'data')
  view.setUint32(40, values.length * 2, true)
  values.forEach((value, i) => view.setInt16(44 + i * 2, value, true))
  return new Uint8Array(view.buffer)
}

describe('decodePcm16MonoWav', () => {
  it('reads the recordings voice input encodes', () => {
    const wave = decodePcm16MonoWav(encodeWav([0, 16384, -16384, 32767, -32768]))
    expect(wave.sampleRate).toBe(16_000)
    expect(Array.from(wave.samples)).toEqual([0, 0.5, -0.5, 32767 / 32768, -1])
  })

  it('skips chunks before the audio data', () => {
    const plain = encodeWav([-16384])
    const list = new Uint8Array([...new TextEncoder().encode('LIST'), 3, 0, 0, 0, 1, 2, 3, 0])
    const wav = new Uint8Array([...plain.subarray(0, 36), ...list, ...plain.subarray(36)])
    expect(Array.from(decodePcm16MonoWav(wav).samples)).toEqual([-0.5])
  })

  it('rejects formats it cannot read', () => {
    const stereo = encodeWav([0])
    new DataView(stereo.buffer).setUint16(22, 2, true)
    expect(() => decodePcm16MonoWav(stereo)).toThrow('Expected 16-bit PCM mono audio')
    expect(() => decodePcm16MonoWav(new Uint8Array(8))).toThrow('Not a WAV file')
  })
})
