import type { EmbeddingModel } from 'ai'
import OpenAICompatible, { type OpenAICompatibleSettings } from '../../../models/openai-compatible'
import type { CallChatCompletionOptions } from '../../../models/types'
import type { ModelDependencies } from '../../../types/adapters'

interface Options extends OpenAICompatibleSettings {}

/** The embeddings endpoint accepts at most 64 inputs per request. */
export const ASSETFEED_MAX_EMBEDDINGS_PER_CALL = 64

export default class AssetFeed extends OpenAICompatible {
  public name = 'AssetFeed'
  public options: Options

  constructor(options: Options, dependencies: ModelDependencies) {
    super(options, dependencies)
    this.options = options
  }

  // embedMany() splits its input by maxEmbeddingsPerCall, so lowering it keeps every request within the limit.
  protected getTextEmbeddingModel(options: CallChatCompletionOptions): EmbeddingModel | null {
    const base = super.getTextEmbeddingModel(options)
    if (!base || typeof base === 'string') return base
    const inner = base as unknown as {
      specificationVersion: string
      provider: string
      modelId: string
      supportsParallelCalls: boolean
      doEmbed: (params: unknown) => Promise<unknown>
    }
    return {
      specificationVersion: inner.specificationVersion,
      provider: inner.provider,
      modelId: inner.modelId,
      maxEmbeddingsPerCall: ASSETFEED_MAX_EMBEDDINGS_PER_CALL,
      supportsParallelCalls: inner.supportsParallelCalls,
      doEmbed: (params: unknown) => inner.doEmbed(params),
    } as unknown as EmbeddingModel
  }
}
