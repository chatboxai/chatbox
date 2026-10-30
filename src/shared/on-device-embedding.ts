/** Provider ID of the models Chatbox downloads and runs itself. */
export const ON_DEVICE_PROVIDER_ID = 'on-device'

/**
 * The embedding model Chatbox downloads. Its ID names one immutable bundle: weights, tokenizer, prefixes, pooling,
 * normalization and truncation. Anything that changes the vectors needs a new ID, because knowledge bases store the
 * vectors of the ID they were indexed with.
 */
export const ON_DEVICE_EMBEDDING_MODEL = {
  id: 'multilingual-e5-small@761b726-int8',
  name: 'Multilingual E5 Small',
  dimensions: 384,
  /** The model files and the inference runtime together. */
  sizeBytes: 149_655_636,
} as const

export const ON_DEVICE_EMBEDDING_MODEL_STRING = `${ON_DEVICE_PROVIDER_ID}:${ON_DEVICE_EMBEDDING_MODEL.id}`

export interface OnDeviceEmbeddingStatus {
  /** False where knowledge bases are unavailable (Windows on ARM). */
  supported: boolean
  installed: boolean
  /** From 0 to 1 while a download runs. */
  downloadProgress?: number
}

/** Result of deleting the model; `usedBy` is set when knowledge bases still use it. */
export interface OnDeviceEmbeddingDeleteResult {
  error?: string
  usedBy?: number
}

/**
 * Passed as `providerOptions` to `embedMany` for search queries. The model embeds queries and documents with
 * different prefixes; values without this option are embedded as documents. Other providers ignore it.
 */
export const EMBEDDING_QUERY_PROVIDER_OPTIONS = { [ON_DEVICE_PROVIDER_ID]: { inputType: 'query' } }
