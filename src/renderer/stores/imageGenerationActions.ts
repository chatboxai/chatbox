import {
  type GenerateImageParams,
  type ImageGenerationHandle,
  ImageGenerationService,
  type StartImageGenerationOptions,
} from '@chatbox/core/application/image-generation'
import { getImageGenerationQueryBridge, type ImageGenerationQueryBridge } from '@chatbox/react'
import { getModel } from '@shared/providers'
import { validateImageGenerationRequest } from '@shared/providers/definitions/image-models'
import type { ImageGeneration } from '@shared/types'
import { useInfiniteQuery, useQueries, useQuery } from '@tanstack/react-query'
import { t } from 'i18next'
import { useSyncExternalStore } from 'react'
import { createModelDependencies } from '@/adapters'
import { currentBlobStorage } from '@/adapters/CurrentBlobStorage'
import { normalizePlausibleModel, normalizePlausibleProvider } from '@/analytics/plausible'
import i18n from '@/i18n'
import { getLogger } from '@/lib/utils'
import { getImageModelCapabilities } from '@/packages/image-model-catalog'
import { authorizeImagePoints, refreshImageLicense } from '@/packages/image-points-billing'
import { normalizeReferenceImage } from '@/packages/normalizeReferenceImage'
import { pollImageTask, submitImageGeneration } from '@/packages/remote'
import platform from '@/platform'
import { StorageKeyGenerator } from '@/storage/StoreStorage'
import { trackEvent } from '@/utils/track'
import { imageGenerationStore } from './imageGenerationStore'
import { queryClient } from './queryClient'
import { settingsStore } from './settingsStore'

export type { GenerateImageParams, ImageGenerationHandle, StartImageGenerationOptions }

const log = getLogger('image-generation-actions')
let service: ImageGenerationService | undefined
let queries: ImageGenerationQueryBridge | undefined

function getLicenseKey(): string {
  const licenseKey = settingsStore.getState().licenseKey
  if (!licenseKey) throw new Error('License key is required for image generation')
  return licenseKey
}

/** The renderer facade and CLI share the same application-owned image jobs. */
export function getImageGenerationService(): ImageGenerationService {
  if (!service) {
    let authorizedLicense: string | undefined
    const instance = new ImageGenerationService({
      storage: platform.getImageGenerationStorage(),
      blobStorage: currentBlobStorage,
      asyncClient: {
        submit: (params) => {
          if (!authorizedLicense || authorizedLicense !== getLicenseKey()) {
            throw new Error(i18n.t<string>('The active license changed. Please try again.'))
          }
          return submitImageGeneration(params, authorizedLicense)
        },
        poll: (taskId, signal) => pollImageTask(taskId, getLicenseKey(), signal),
      },
      createModel: async (model) =>
        getModel(
          { provider: model.provider, modelId: model.modelId },
          settingsStore.getState().getSettings(),
          await platform.getConfig(),
          await createModelDependencies()
        ),
      resolveReferenceImage: async (key) => (await createModelDependencies()).storage.getImage(key),
      prepareReferenceImage: async (data) => {
        try {
          return await normalizeReferenceImage(data)
        } catch {
          throw new Error(t('Unable to open file') || 'Unable to open file')
        }
      },
      validateRequest: async (params, signal) => {
        if (params.model.provider === 'chatbox-ai') getLicenseKey()
        const capabilities = await getImageModelCapabilities(
          params.model,
          settingsStore.getState().getSettings(),
          signal
        )
        validateImageGenerationRequest({
          modelId: params.model.modelId,
          capabilities,
          aspectRatio: params.aspectRatio,
          referenceCount: params.referenceImages.length,
        })
      },
      authorizeRequest: async (params, signal, interactive) => {
        authorizedLicense = params.model.provider === 'chatbox-ai' ? getLicenseKey() : undefined
        await authorizeImagePoints(params, signal, interactive)
      },
      createImageKey: (recordId) => StorageKeyGenerator.picture(`image-gen:${recordId}`),
      onGenerate: (params, path) =>
        trackEvent('generate_image', {
          provider: normalizePlausibleProvider(params.model.provider),
          model: normalizePlausibleModel(params.model.provider, params.model.modelId),
          num_images: params.imageGenerateNum || 1,
          has_reference: params.referenceImages.length > 0,
          ...(path === 'direct' ? { path } : {}),
        }),
      onError: (error) => log.error('Image generation failed:', error),
    })
    let wasGenerating = false
    instance.subscribe(() => {
      const isGeneratingNow = instance.getSnapshot().currentGeneratingId !== null
      if (wasGenerating && !isGeneratingNow && authorizedLicense) {
        void refreshImageLicense(authorizedLicense).catch(() => undefined)
      }
      wasGenerating = isGeneratingNow
    })
    instance.subscribeRecords((event) => {
      if (event.type === 'deleted') {
        if (imageGenerationStore.getState().currentRecordId === event.id) {
          imageGenerationStore.getState().setCurrentRecordId(null)
        }
      }
    })
    queries = getImageGenerationQueryBridge(instance, queryClient)
    service = instance
  }
  return service
}

export function getImageGenerationQueries(): ImageGenerationQueryBridge {
  getImageGenerationService()
  if (!queries) throw new Error('Image generation queries are unavailable.')
  return queries
}

export function getCurrentGeneratingId(): string | null {
  return getImageGenerationService().getSnapshot().currentGeneratingId
}

export function isGenerating(): boolean {
  return getCurrentGeneratingId() !== null
}

export function useCurrentGeneratingId(): string | null {
  const instance = getImageGenerationService()
  return useSyncExternalStore(instance.subscribe, getCurrentGeneratingId, getCurrentGeneratingId)
}

export function useImageGenerationHistory(pageSize = 20) {
  return useInfiniteQuery(getImageGenerationQueries().historyOptions(pageSize))
}

export function useImageGenerationConversationRecords() {
  return useQuery(getImageGenerationQueries().conversationRecordsOptions())
}

export function useImageGenerationRecord(id: string | null) {
  return useQuery(getImageGenerationQueries().recordOptions(id))
}

export function useImageGenerationRecords(ids: string[]) {
  return useQueries({
    queries: ids.map((id) => getImageGenerationQueries().recordOptions(id)),
    combine: (results) => results.map((result) => result.data ?? null),
  })
}

export function deleteRecord(id: string): Promise<void> {
  return getImageGenerationService().deleteRecord(id)
}

export async function startImageGeneration(
  params: GenerateImageParams,
  options: StartImageGenerationOptions = {}
): Promise<ImageGenerationHandle> {
  const selectionRevision = imageGenerationStore.getState().selectionRevision
  const handle = await getImageGenerationService().start(params, { interactive: true, ...options })
  if (imageGenerationStore.getState().selectionRevision === selectionRevision) {
    imageGenerationStore.getState().setCurrentRecordId(handle.recordId)
  }
  return handle
}

export async function createAndGenerate(
  params: GenerateImageParams,
  options?: StartImageGenerationOptions
): Promise<string> {
  return (await startImageGeneration(params, options)).recordId
}

export function cancelGeneration(): void {
  getImageGenerationService().cancel()
}

export function resumeGeneration(recordId: string): Promise<ImageGeneration | null> {
  return getImageGenerationService().resume(recordId)
}

export async function retryGeneration(recordId: string): Promise<void> {
  try {
    await getImageGenerationService().retry(recordId, { interactive: true })
  } catch (error) {
    if (!(error instanceof Error && error.name === 'AbortError')) throw error
  }
}
