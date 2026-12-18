import { isUsingOAuth, mergeSharedOAuthProviderSettings } from '@shared/oauth'
import type { PlatformType } from '@shared/platform'
import { resolveCustomProviderRoute } from '@shared/providers/api-style'
import { getImageModelFamily, getRatioOptionsForModel } from '@shared/providers/definitions/image-models'
import {
  type ImageGenerationModel,
  type ImageModelCapabilities,
  ModelProviderEnum,
  ModelProviderType,
  type ProviderModelInfo,
  type Settings,
} from '@shared/types'
import { z } from 'zod'

export interface ImageModelOption {
  modelId: string
  displayName: string
  description?: string
  pointsPerImage?: number
  capabilities?: ImageModelCapabilities
  imageGeneration?: boolean
  imageEditing?: boolean
}

export type ImageModelPurpose = 'generation' | 'editing'

/** Missing flags on existing and newly added image models enable both workflows. */
export function supportsImageModelPurpose(
  model: Pick<ImageModelOption, 'imageGeneration' | 'imageEditing'>,
  purpose: ImageModelPurpose
): boolean {
  return purpose === 'generation' ? (model.imageGeneration ?? true) : (model.imageEditing ?? true)
}

export function filterImageModelGroups(
  groups: readonly ImageModelGroup[],
  purpose: ImageModelPurpose
): ImageModelGroup[] {
  return groups.flatMap((group) => {
    const models = group.models.filter((model) => supportsImageModelPurpose(model, purpose))
    return models.length ? [{ ...group, models }] : []
  })
}

const imageModelManifestResponseSchema = z.object({
  data: z.object({
    imageModels: z
      .array(
        z.object({
          modelId: z.string(),
          modelName: z.string().optional(),
          description: z.string().optional(),
          points_per_image: z.number().int().positive().optional().catch(undefined),
        })
      )
      .optional()
      .default([]),
  }),
})

export function parseImageModelManifestResponse(payload: unknown): ImageModelOption[] {
  return imageModelManifestResponseSchema.parse(payload).data.imageModels.map((model) => ({
    modelId: model.modelId,
    displayName: model.modelName || model.modelId,
    ...(model.description ? { description: model.description } : {}),
    ...(model.points_per_image !== undefined ? { pointsPerImage: model.points_per_image } : {}),
  }))
}

export interface ImageModelProvider {
  id: string
  name: string
  isCustom?: boolean
  type?: ModelProviderType
}

export interface ImageModelGroup {
  label: string
  providerId: string
  isCustom?: boolean
  models: ImageModelOption[]
}

export type RemoteImageModels = Partial<Record<ModelProviderEnum, readonly ImageModelOption[]>>

export function manualImageModelToOption(
  model: ProviderModelInfo & { description?: string; pointsPerImage?: number }
): ImageModelOption {
  return {
    modelId: model.modelId,
    displayName: model.nickname || model.modelId,
    ...(model.description ? { description: model.description } : {}),
    ...(model.pointsPerImage !== undefined ? { pointsPerImage: model.pointsPerImage } : {}),
    ...(model.imageGeneration !== undefined ? { imageGeneration: model.imageGeneration } : {}),
    ...(model.imageEditing !== undefined ? { imageEditing: model.imageEditing } : {}),
  }
}

export function mergeImageModels(
  remoteModels: readonly ImageModelOption[],
  manualModels: readonly ImageModelOption[]
): ImageModelOption[] {
  const modelsById = new Map<string, ImageModelOption>()
  for (const model of remoteModels) modelsById.set(model.modelId, model)
  for (const model of manualModels) {
    modelsById.set(model.modelId, { ...modelsById.get(model.modelId), ...model })
  }
  return [...modelsById.values()]
}

export function isOpenAIImageGenerationAuthSupported(
  providers: Settings['providers'],
  platform: PlatformType
): boolean {
  return !isUsingOAuth(mergeSharedOAuthProviderSettings(ModelProviderEnum.OpenAI, providers), platform)
}

/** Image catalogs require provider authentication, even when a built-in model is configured manually. */
export function getConfiguredImageProviders(
  providers: readonly ImageModelProvider[],
  settings: Settings,
  platform: PlatformType
): ImageModelProvider[] {
  return providers.filter((provider) => {
    if (provider.isCustom) return Boolean(settings.providers?.[provider.id]?.models?.length)
    if (provider.id === ModelProviderEnum.ChatboxAI) return Boolean(settings.licenseKey)
    if (
      ![
        ModelProviderEnum.OpenAI,
        ModelProviderEnum.OpenAIResponses,
        ModelProviderEnum.Gemini,
        ModelProviderEnum.OpenRouter,
      ].includes(provider.id as ModelProviderEnum)
    )
      return false
    const configured = mergeSharedOAuthProviderSettings(provider.id, settings.providers)
    return Boolean(configured.apiKey || isUsingOAuth(configured, platform))
  })
}

/** Shared Web/native projection; manual names override remote labels without discarding capabilities. */
export function buildImageModelGroups(options: {
  providers: readonly ImageModelProvider[]
  settings: Pick<Settings, 'providers'>
  platform: PlatformType
  remoteModels: RemoteImageModels
}): ImageModelGroup[] {
  const { providers, settings, platform, remoteModels } = options
  const groups: ImageModelGroup[] = []
  const builtin = (id: ModelProviderEnum) => providers.find((provider) => provider.id === id && !provider.isCustom)
  const add = (provider: ImageModelProvider | undefined, remote: readonly ImageModelOption[] = [], manual = true) => {
    if (!provider) return
    const providerSettings = settings.providers?.[provider.id]
    const configuredModels = providerSettings?.models ?? []
    const manualModels = manual
      ? configuredModels
          .filter((model) => model.type === 'image')
          .filter(
            (model) =>
              !provider.isCustom ||
              resolveCustomProviderRoute({
                primaryType: provider.type,
                providerSetting: providerSettings,
                apiHost: '',
                apiPath: '',
                model,
              }).type !== ModelProviderType.Claude
          )
          .map(manualImageModelToOption)
      : []
    const remoteWithOverrides = remote.map((model) => {
      const configured = configuredModels.find((item) => item.modelId === model.modelId)
      return {
        ...model,
        ...(configured?.imageGeneration !== undefined ? { imageGeneration: configured.imageGeneration } : {}),
        ...(configured?.imageEditing !== undefined ? { imageEditing: configured.imageEditing } : {}),
      }
    })
    let models = mergeImageModels(remoteWithOverrides, manualModels)
    if (provider.id === ModelProviderEnum.ChatboxAI) {
      const excluded = new Set(settings.providers?.[provider.id]?.excludedModels ?? [])
      models = models.filter((model) => !excluded.has(model.modelId))
    }
    if (models.length)
      groups.push({
        label: provider.name,
        providerId: provider.id,
        ...(provider.isCustom ? { isCustom: true } : {}),
        models,
      })
  }
  add(builtin(ModelProviderEnum.ChatboxAI), remoteModels[ModelProviderEnum.ChatboxAI], false)
  add(builtin(ModelProviderEnum.Gemini), remoteModels[ModelProviderEnum.Gemini])
  for (const provider of providers.filter(
    (provider) => provider.isCustom && provider.type === ModelProviderType.Gemini
  )) {
    add(provider, remoteModels[ModelProviderEnum.Gemini])
  }
  if (isOpenAIImageGenerationAuthSupported(settings.providers, platform)) {
    add(builtin(ModelProviderEnum.OpenAI), remoteModels[ModelProviderEnum.OpenAI])
  }
  add(builtin(ModelProviderEnum.OpenRouter), remoteModels[ModelProviderEnum.OpenRouter])
  // Responses mainline models are explicitly tagged as Image models by the user.
  add(builtin(ModelProviderEnum.OpenAIResponses))
  for (const provider of providers.filter(
    (provider) =>
      provider.isCustom &&
      (provider.type === ModelProviderType.OpenAI ||
        provider.type === ModelProviderType.OpenAIResponses ||
        provider.type === ModelProviderType.Claude ||
        provider.type === undefined)
  )) {
    add(provider)
  }
  return groups
}

export function getImageModelRatioOptions(modelId: string, capabilities?: ImageModelCapabilities): string[] {
  return capabilities
    ? [...new Set(['auto', ...(capabilities.aspectRatio?.values ?? [])])]
    : getRatioOptionsForModel(modelId)
}

export function resolveImageRatioSelection(selectedRatio: string, ratioOptions: readonly string[]): string {
  return ratioOptions.includes(selectedRatio) ? selectedRatio : 'auto'
}

export function resolveImageModelSelection(
  modelGroups: readonly ImageModelGroup[],
  selectedProvider: string,
  selectedModel: string,
  purpose: ImageModelPurpose = 'generation'
): { provider: string; model: string } | null {
  const eligibleGroups = filterImageModelGroups(modelGroups, purpose)
  if (
    eligibleGroups
      .find((group) => group.providerId === selectedProvider)
      ?.models.some((model) => model.modelId === selectedModel)
  ) {
    return { provider: selectedProvider, model: selectedModel }
  }
  const group = eligibleGroups.find((group) => group.models.length)
  const model = group?.models[0]
  return group && model ? { provider: group.providerId, model: model.modelId } : null
}

/** Only providers with an implemented reference-image request protocol can expose the upload action. */
export function supportsImageReferenceInput(
  model: ImageGenerationModel,
  capabilities?: ImageModelCapabilities,
  providerType?: ModelProviderType
): boolean {
  if (
    capabilities?.inputReferences === null ||
    capabilities?.inputReferences?.max === 0 ||
    getImageModelFamily(model.modelId) === 'dall-e-3'
  )
    return false
  if (model.provider === ModelProviderEnum.ChatboxAI) {
    return true
  }
  if (model.provider === ModelProviderEnum.OpenRouter) return Boolean(capabilities?.inputReferences)
  return (
    [ModelProviderEnum.OpenAI, ModelProviderEnum.OpenAIResponses, ModelProviderEnum.Gemini].includes(
      model.provider as ModelProviderEnum
    ) ||
    (providerType !== undefined &&
      [ModelProviderType.OpenAI, ModelProviderType.OpenAIResponses, ModelProviderType.Gemini].includes(providerType))
  )
}
