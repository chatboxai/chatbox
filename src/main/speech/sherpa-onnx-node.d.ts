/** The parts of sherpa-onnx's Node addon that Qwen3-ASR transcription uses. */
declare module 'sherpa-onnx-node' {
  export interface OfflineRecognizerConfig {
    modelConfig: {
      qwen3Asr: { convFrontend: string; encoder: string; decoder: string; tokenizer: string; maxNewTokens?: number }
      numThreads?: number
      provider?: 'cpu'
    }
  }

  export interface OfflineStream {
    acceptWaveform(wave: { samples: Float32Array; sampleRate: number }): void
  }

  export class OfflineRecognizer {
    static createAsync(config: OfflineRecognizerConfig): Promise<OfflineRecognizer>
    createStream(): OfflineStream
    decodeAsync(stream: OfflineStream): Promise<{ text: string }>
  }

  const sherpa: { OfflineRecognizer: typeof OfflineRecognizer }
  export default sherpa
}
