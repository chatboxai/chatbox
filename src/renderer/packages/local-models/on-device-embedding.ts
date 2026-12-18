import {
  ON_DEVICE_EMBEDDING_MODEL,
  ON_DEVICE_EMBEDDING_MODEL_STRING,
  ON_DEVICE_PROVIDER_ID,
  type OnDeviceEmbeddingStatus,
} from '@shared/on-device-embedding'
import { parseKnowledgeBaseModelString } from '@shared/utils/knowledge-base-model-parser'
import { useQuery } from '@tanstack/react-query'
import platform from '@/platform'

export const ON_DEVICE_EMBEDDING_STATUS_KEY = ['local-models', 'on-device-embedding-status']

/** Status of the downloaded embedding model; null on platforms that cannot run it. */
export function useOnDeviceEmbeddingStatus() {
  return useQuery({
    queryKey: ON_DEVICE_EMBEDDING_STATUS_KEY,
    queryFn: () => platform.onDeviceEmbedding?.getStatus() ?? null,
    staleTime: 60_000,
  })
}

export function isOnDeviceModelString(modelString: string | null | undefined) {
  return parseKnowledgeBaseModelString(modelString ?? '')?.providerId === ON_DEVICE_PROVIDER_ID
}

/**
 * Knowledge base embedding options for the downloaded model: offered once it is downloaded, and kept for knowledge
 * bases that already use it so their selection still shows.
 */
export function onDeviceEmbeddingOptionGroups(
  status: OnDeviceEmbeddingStatus | null | undefined,
  usedModels: string[],
  groupLabel: string
) {
  if (!status?.installed && !usedModels.includes(ON_DEVICE_EMBEDDING_MODEL_STRING)) return []
  return [
    {
      group: groupLabel,
      items: [{ label: `${groupLabel} | ${ON_DEVICE_EMBEDDING_MODEL.name}`, value: ON_DEVICE_EMBEDDING_MODEL_STRING }],
    },
  ]
}
