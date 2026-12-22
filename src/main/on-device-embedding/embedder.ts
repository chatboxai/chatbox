import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export type EmbeddingInputType = 'query' | 'passage'

// E5 is trained with these prefixes and reads at most 512 tokens; text past that is dropped.
const PREFIXES: Record<EmbeddingInputType, string> = { query: 'query: ', passage: 'passage: ' }
const MAX_TOKENS = 512
const EOS_TOKEN_ID = 2

export interface EmbeddingSession<Tensor> {
  readonly inputNames: readonly string[]
  readonly outputNames: readonly string[]
  run(feeds: Record<string, Tensor>): Promise<Record<string, { data: unknown; dims: readonly number[] }>>
}

export interface EmbeddingTokenizer {
  encode(text: string): { ids: number[] }
}

export interface Embedder {
  embed(text: string, inputType: EmbeddingInputType): Promise<{ vector: number[]; tokens: number }>
}

/**
 * Embeds one text per run: the model quantizes activations per run, so batching would make a text's vector depend
 * on the texts next to it. The vector is the L2-normalized mean of the token states.
 */
export function createEmbedder<Tensor>(
  session: EmbeddingSession<Tensor>,
  tokenizer: EmbeddingTokenizer,
  makeTensor: (data: BigInt64Array, dims: number[]) => Tensor
): Embedder {
  return {
    async embed(text, inputType) {
      let ids = tokenizer.encode(PREFIXES[inputType] + text).ids
      if (ids.length > MAX_TOKENS) ids = [...ids.slice(0, MAX_TOKENS - 1), EOS_TOKEN_ID]
      const dims = [1, ids.length]
      const inputs: Record<string, BigInt64Array> = {
        input_ids: BigInt64Array.from(ids, BigInt),
        attention_mask: new BigInt64Array(ids.length).fill(1n),
        token_type_ids: new BigInt64Array(ids.length),
      }
      const feeds: Record<string, Tensor> = {}
      for (const name of session.inputNames) feeds[name] = makeTensor(inputs[name], dims)

      const output = (await session.run(feeds))[session.outputNames[0]]
      if (!(output.data instanceof Float32Array)) throw new Error('Unexpected embedding model output')
      const hidden = output.dims[2]
      const vector = new Array<number>(hidden).fill(0)
      for (let token = 0; token < ids.length; token++) {
        for (let i = 0; i < hidden; i++) vector[i] += output.data[token * hidden + i]
      }
      const norm = Math.hypot(...vector)
      return { vector: vector.map((value) => value / norm), tokens: ids.length }
    },
  }
}

/** Threads for inference; more than four adds little for a model this small. */
function threadCount() {
  return Math.min(4, Math.max(1, Math.floor(os.availableParallelism() / 2)))
}

/** Reads a file as a plain Uint8Array view, which is what onnxruntime-web's types accept. */
async function readBytes(file: string) {
  const buffer = await readFile(file)
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
}

/** Loads the downloaded model into the downloaded WebAssembly runtime. */
export async function loadEmbedder(modelDir: string, runtimeDir: string): Promise<Embedder> {
  const [ort, { Tokenizer }] = await Promise.all([import('onnxruntime-web'), import('@huggingface/tokenizers')])
  ort.env.wasm.numThreads = threadCount()
  ort.env.wasm.wasmPaths = { mjs: pathToFileURL(path.join(runtimeDir, 'ort-wasm-simd-threaded.mjs')).href }
  ort.env.wasm.wasmBinary = await readBytes(path.join(runtimeDir, 'ort-wasm-simd-threaded.wasm'))
  const [model, tokenizerJson, tokenizerConfig] = await Promise.all([
    readBytes(path.join(modelDir, 'onnx/model_quantized.onnx')),
    readFile(path.join(modelDir, 'tokenizer.json'), 'utf8'),
    readFile(path.join(modelDir, 'tokenizer_config.json'), 'utf8'),
  ])
  const session = await ort.InferenceSession.create(model, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  })
  const tokenizer = new Tokenizer(JSON.parse(tokenizerJson), JSON.parse(tokenizerConfig))
  return createEmbedder(session, tokenizer, (data, dims) => new ort.Tensor('int64', data, dims))
}
