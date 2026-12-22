import { isAllowedDesktopModel, isFreeDesktopProviderId } from '@shared/models/free-desktop-policy'
import { SystemProviders } from '@shared/defaults'
import { mergeSharedOAuthProviderSettings } from '@shared/oauth'
import { isSettingsProviderActivated } from '@shared/provider-settings-presentation'
import { isProviderAvailableOnPlatform } from '@shared/providers'
import type { ProviderInfo } from '@shared/types'
import { useCallback, useMemo } from 'react'
import { enrichModelsFromRegistry, useModelRegistryVersion } from '@/packages/model-registry'
import platform from '@/platform'
import { useSettingsStore } from '@/stores/settingsStore'

export const useProviders = () => {
  useModelRegistryVersion()

  const setSettings = useSettingsStore((state) => state.setSettings)
  const favoritedModelsSetting = useSettingsStore((state) => state.favoritedModels)
  const licenseKey = useSettingsStore((state) => state.licenseKey)
  const providerSettingsMap = useSettingsStore((state) => state.providers)

  const allProviderBaseInfos = useMemo(() => SystemProviders().filter((p) => isFreeDesktopProviderId(p.id) && isProviderAvailableOnPlatform(p.id, platform.type)), [])
  const providers = useMemo(
    () =>
      allProviderBaseInfos
        .map((p) => {
          const providerSettings = mergeSharedOAuthProviderSettings(p.id, providerSettingsMap)
          if (isSettingsProviderActivated(p, { licenseKey, providers: providerSettingsMap }, platform.type)) {
            const baseModels = providerSettings?.models || p.defaultSettings?.models || []
            return {
              ...p,
              ...providerSettings,
              // 如果没有自定义 models 列表，使用 defaultSettings，否则被自定义的列表（可能有添加或删除部分 model）覆盖, 不能包含用户排除过的 models
              models: enrichModelsFromRegistry(baseModels.filter((m) => isAllowedDesktopModel(p.id, m.modelId)), p.id),
            } as ProviderInfo
          } else {
            return null
          }
        })
        .filter((p) => !!p),
    [providerSettingsMap, allProviderBaseInfos, licenseKey]
  )

  const favoritedModels = useMemo(
    () =>
      favoritedModelsSetting
        ?.map((m) => {
          const provider = providers.find((p) => p.id === m.provider)
          const model = (provider?.models || provider?.defaultSettings?.models)?.find((mm) => mm.modelId === m.model)

          if (provider && model) {
            return {
              provider,
              model,
            }
          }
        })
        .filter((fm) => !!fm),
    [favoritedModelsSetting, providers]
  )

  const favoriteModel = useCallback(
    (provider: string, model: string) => {
      setSettings({
        favoritedModels: [
          ...(favoritedModelsSetting || []),
          {
            provider,
            model,
          },
        ],
      })
    },
    [favoritedModelsSetting, setSettings]
  )

  const unfavoriteModel = useCallback(
    (provider: string, model: string) => {
      setSettings({
        favoritedModels: (favoritedModelsSetting || []).filter((m) => m.provider !== provider || m.model !== model),
      })
    },
    [favoritedModelsSetting, setSettings]
  )

  const isFavoritedModel = useCallback(
    (provider: string, model: string) =>
      !!favoritedModels?.find((m) => m.provider?.id === provider && m.model?.modelId === model),
    [favoritedModels]
  )

  return {
    providers,
    favoritedModels,
    favoriteModel,
    unfavoriteModel,
    isFavoritedModel,
  }
}
