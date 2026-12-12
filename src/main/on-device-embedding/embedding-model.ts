import type { EmbeddingModelV4 } from '@ai-sdk/provider'
import { ON_DEVICE_EMBEDDING_MODEL, ON_DEVICE_PROVIDER_ID } from '../../shared/on-device-embedding'
import { getOnDeviceEmbeddingDirs, isOnDeviceEmbeddingInstalled } from './model'
import { embedInWorker } from './process'

/** An ai-sdk embedding model that runs the downloaded model on this device. */
export function createOnDeviceEmbeddingModel(modelId: string): EmbeddingModelV4 {
  if (modelId !== ON_DEVICE_EMBEDDING_MODEL.id) throw new Error(`Unknown on-device embedding model: ${modelId}`)
  return {
    specificationVersion: 'v4',
    provider: ON_DEVICE_PROVIDER_ID,
    modelId,
    // Keeps each call short enough to cancel and to report errors promptly; the process embeds one value at a time.
    maxEmbeddingsPerCall: 64,
    supportsParallelCalls: false,
    async doEmbed({ values, abortSignal, providerOptions }) {
      const dirs = getOnDeviceEmbeddingDirs()
      if (!(await isOnDeviceEmbeddingInstalled(dirs))) {
        throw new Error("The on-device embedding model isn't downloaded. Download it in Settings → Local Models.")
      }
      const inputType = providerOptions?.[ON_DEVICE_PROVIDER_ID]?.inputType === 'query' ? 'query' : 'passage'
      const { embeddings, tokens } = await embedInWorker({ ...dirs, values, inputType }, abortSignal)
      return { embeddings, usage: { tokens }, warnings: [] }
    },
  }
}
