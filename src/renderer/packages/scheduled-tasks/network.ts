import { getProviderSettings } from '@shared/providers'
import { resolveCustomProviderRoute } from '@shared/providers/api-style'
import { resolveProviderModelInfo } from '@shared/providers/model-config'
import { ModelProviderEnum, type Settings } from '@shared/types'
import type { Task } from './schedule'

export function needsNetwork(task: Pick<Task, 'provider' | 'modelId' | 'web'>, settings: Settings) {
  if (task.web || task.provider === ModelProviderEnum.ChatboxAI) return true
  try {
    const { providerSetting, providerBaseInfo, formattedApiHost } = getProviderSettings(task, settings)
    let host = formattedApiHost
    if (providerBaseInfo.isCustom) {
      const saved = providerSetting.models?.find((model) => model.modelId === task.modelId)
      host = resolveCustomProviderRoute({
        primaryType: providerBaseInfo.type,
        providerSetting,
        apiHost: host,
        apiPath: providerSetting.apiPath ?? '',
        model: resolveProviderModelInfo(saved ?? { modelId: task.modelId }, task.provider),
      }).apiHost
    }
    const { hostname, protocol } = new URL(host)
    if (protocol !== 'http:' && protocol !== 'https:') return true
    return hostname !== 'localhost' && hostname !== '[::1]' && !/^127(?:\.\d{1,3}){3}$/.test(hostname)
  } catch {
    return true
  }
}
