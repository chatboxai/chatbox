import { describe, expect, it } from 'vitest'
import { downsample, encodeWav } from './wav'

describe('encodeWav', () => {
  it('writes a 16 kHz mono 16-bit PCM header', () => {
    const wav = encodeWav(new Float32Array(16_000))
    const view = new DataView(wav.buffer)
    expect(new TextDecoder().decode(wav.slice(0, 4))).toBe('RIFF')
    expect(new TextDecoder().decode(wav.slice(8, 16))).toBe('WAVEfmt ')
    expect(view.getUint16(22, true)).toBe(1)
    expect(view.getUint32(24, true)).toBe(16_000)
    expect(view.getUint16(34, true)).toBe(16)
    expect(view.getUint32(40, true)).toBe(32_000)
    expect(wav.length).toBe(44 + 32_000)
    // One second of audio: data bytes / byte rate.
    expect(view.getUint32(40, true) / view.getUint32(28, true)).toBe(1)
  })

  it('clamps samples to the 16-bit range', () => {
    const view = new DataView(encodeWav(new Float32Array([2, -2, 0.5])).buffer)
    expect(view.getInt16(44, true)).toBe(0x7fff)
    expect(view.getInt16(46, true)).toBe(-0x8000)
    expect(view.getInt16(48, true)).toBe(Math.trunc(0.5 * 0x7fff))
  })
})

describe('downsample', () => {
  it('converts 48 kHz input to 16 kHz by averaging', () => {
    const output = downsample(new Float32Array([0, 0.3, 0.6, 1, 1, 1]), 48_000)
    expect(output).toHaveLength(2)
    expect(output[0]).toBeCloseTo(0.3)
    expect(output[1]).toBeCloseTo(1)
  })

  it('keeps 16 kHz input unchanged', () => {
    const input = new Float32Array([0.1, 0.2])
    expect(downsample(input, 16_000)).toBe(input)
  })
})
