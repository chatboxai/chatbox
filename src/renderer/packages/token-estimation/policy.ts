import { getModel } from '@shared/providers'
import type { SessionSettings } from '@shared/types'
import { createModelDependencies } from '@/adapters'
import { getRegistry } from '@/packages/model-registry'
import platform from '@/platform'
import { createSandboxProvider } from '@/sandbox'
import { resolveContextSandbox } from '@/sandbox/context'
import { settingsService } from '@/settings-runtime'
import * as settingActions from '@/stores/settingActions'

export async function resolveTokenSandboxMode(enabled: boolean, supportsAgent: boolean, settings: SessionSettings) {
  const result = await resolveContextSandbox({
    enabled,
    model: { isSupportToolUse: () => supportsAgent },
    settings,
    createProvider: createSandboxProvider,
    isPro: settingActions.isPro,
  })
  return result.canExecuteCode
}

export async function resolveTokenEstimationPolicy(settings: SessionSettings, workMode: boolean) {
  await getRegistry()
  const model = getModel(
    settings,
    settingsService.getSettings(),
    await platform.getConfig(),
    await createModelDependencies()
  )
  return {
    modelSupportToolUseForFile: model.isSupportToolUse('read-file'),
    sandboxMode: await resolveTokenSandboxMode(workMode, model.isSupportToolUse('agent'), settings),
  }
}

const RUNTIME_CONTEXT_TIMEOUT_MS = 3_000

/** Context the model's service currently runs it with, for models whose service reports one. */
export async function readRuntimeContextWindow(settings: SessionSettings): Promise<number | undefined> {
  const model = getModel(
    settings,
    settingsService.getSettings(),
    await platform.getConfig(),
    await createModelDependencies()
  )
  return model.getRuntimeContextWindow?.(AbortSignal.timeout(RUNTIME_CONTEXT_TIMEOUT_MS))
}
