import { isAllowedDesktopModel, isFreeDesktopProviderId } from '../../../shared/models/free-desktop-policy'
import { getProviderDefinition } from '../../../shared/providers'
import { mergeReportedModels } from '../../../shared/providers/model-config'
import type {
  ModelProvider,
  ProviderBaseInfo,
  ProviderModelInfo,
  ProviderSettings,
  SessionType,
} from '../../../shared/types'
import { getDiscoveredModels, getProviderModelsFromRegistry, getRegistry } from '../../packages/model-registry'
import * as remote from '../../packages/remote'
import type { ModelSettingUtil } from './interface'

/** The manifest names the display name `modelName`; saved models call it `nickname`. */
function toProviderModelInfo({
  modelName,
  description: _description,
  contextWindow,
  ...model
}: remote.RemoteModelInfo): ProviderModelInfo {
  return { ...model, nickname: modelName, ...(contextWindow ? { contextWindow } : {}) }
}

export default abstract class BaseConfig implements ModelSettingUtil {
  public abstract provider: ModelProvider
  public abstract getCurrentModelDisplayName(
    model: string,
    sessionType: SessionType,
    providerSettings?: ProviderSettings,
    providerBaseInfo?: ProviderBaseInfo
  ): Promise<string>

  protected abstract listProviderModels(settings: ProviderSettings): Promise<ProviderModelInfo[]>

  private async listRemoteProviderModels(): Promise<ProviderModelInfo[]> {
    return await remote
      .getModelManifest({
        aiProvider: this.provider,
      })
      .then((res) => {
        return Array.isArray(res.models) ? res.models.map(toProviderModelInfo) : []
      })
      .catch(() => {
        return []
      })
  }

  // 有四个来源：本地写死、后端配置、服务商模型列表、models.dev registry（fallback + discovered）
  public async getMergeOptionGroups(providerSettings: ProviderSettings): Promise<ProviderModelInfo[]> {
    if (isFreeDesktopProviderId(this.provider)) {
      // Only list models reported by the selected server (plus explicitly saved free/local models).
      // Do not mix in the remote Chatbox manifest or discovered paid registry models.
      const fetched = await this.listProviderModels(providerSettings)
      return this.mergeOptionGroups(providerSettings.models || [], fetched)
        .filter((m) => isAllowedDesktopModel(this.provider, m.modelId))
    }
    const definition = getProviderDefinition(this.provider)
    if (definition?.modelsDevProviderId) {
      await getRegistry()
    }

    const localOptionGroups = providerSettings.models || []
    const [remoteModels, providerApiModels] = await Promise.all([
      this.listRemoteProviderModels().catch(() => {
        return []
      }),
      this.listProviderModels(providerSettings).catch(() => {
        return []
      }),
    ])

    const safeRemoteModels = Array.isArray(remoteModels) ? remoteModels : []
    let safeProviderModels = Array.isArray(providerApiModels) ? providerApiModels : []

    // Fallback: 当 provider API 返回空时，使用 models.dev registry 的 curated model list
    let usedRegistryFallback = false
    if (safeProviderModels.length === 0 && definition?.modelsDevProviderId && definition?.curatedModelIds) {
      const registryModels = getProviderModelsFromRegistry(this.provider)
      if (registryModels.length > 0) {
        // 只使用 curated models 作为 fallback（不包含所有 registry models）
        const curatedSet = new Set(definition.curatedModelIds.map((id) => id.toLowerCase()))
        safeProviderModels = registryModels.filter((m) => curatedSet.has(m.modelId.toLowerCase()))
        usedRegistryFallback = true
      }
    }

    const remoteOptionGroups = [...safeRemoteModels, ...safeProviderModels]
    // 返回可直接保存的模型事实；展示时再通过 resolveProviderModelInfo 解析
    const mergedModels = this.mergeOptionGroups(localOptionGroups, remoteOptionGroups)

    // 追加近期发布的 discovered models（不在 curated list 中的新 model）
    // 仅当 provider API 成功返回时才追加（fallback 路径下不追加未经确认的模型）
    if (!usedRegistryFallback && definition?.modelsDevProviderId && definition?.curatedModelIds) {
      const existingIds = mergedModels.map((m) => m.modelId)
      const discovered = getDiscoveredModels(this.provider, definition.curatedModelIds, existingIds)
      if (discovered.length > 0) {
        mergedModels.push(...discovered)
      }
    }

    return mergedModels
  }

  /** Saved models keep their order and names; facts reported by the fetched lists refresh them. */
  protected mergeOptionGroups(localOptionGroups: ProviderModelInfo[], remoteOptionGroups: ProviderModelInfo[]) {
    return mergeReportedModels(localOptionGroups, remoteOptionGroups)
  }
}
