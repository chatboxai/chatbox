import { downsample, encodeWav } from './wav'

export interface Recording {
  /** Stops capture and returns the recording as a 16 kHz mono WAV file. */
  stop(): Uint8Array<ArrayBuffer>
  cancel(): void
}

/** Captures the default microphone. `onLevel` receives the input level (0–1) for each audio block. */
export async function startRecording(onLevel: (level: number) => void): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  })
  const context = new AudioContext()
  const source = context.createMediaStreamSource(stream)
  // ScriptProcessorNode keeps capture in one file; a 60-second dictation does not need an AudioWorklet.
  const processor = context.createScriptProcessor(4096, 1, 1)
  const chunks: Float32Array[] = []
  processor.onaudioprocess = (event) => {
    const samples = new Float32Array(event.inputBuffer.getChannelData(0))
    chunks.push(samples)
    let sum = 0
    for (const sample of samples) sum += sample * sample
    onLevel(Math.min(1, Math.sqrt(sum / samples.length) * 4))
  }
  source.connect(processor)
  processor.connect(context.destination)

  const release = () => {
    processor.onaudioprocess = null
    source.disconnect()
    processor.disconnect()
    for (const track of stream.getTracks()) track.stop()
    void context.close()
  }

  return {
    stop() {
      release()
      const merged = new Float32Array(chunks.reduce((total, chunk) => total + chunk.length, 0))
      let offset = 0
      for (const chunk of chunks) {
        merged.set(chunk, offset)
        offset += chunk.length
      }
      return encodeWav(downsample(merged, context.sampleRate))
    },
    cancel: release,
  }
}
