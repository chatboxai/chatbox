import deepmerge from 'deepmerge'
import { createDefaultSettings } from './settings-defaults'
import { type Settings, SettingsSchema } from './settings-schema'

export function mergeSettingsWithDefaults(persisted: unknown): Settings {
  const persistedSettings =
    persisted && typeof persisted === 'object' && !Array.isArray(persisted)
      ? (persisted as Partial<Settings> & { memorySearchEnabled?: unknown })
      : {}
  const { memorySearchEnabled, ...currentSettings } = persistedSettings
  // Preserve the opt-in from preview builds that used the original setting name.
  if (currentSettings.conversationHistorySearchEnabled === undefined && typeof memorySearchEnabled === 'boolean') {
    currentSettings.conversationHistorySearchEnabled = memorySearchEnabled
  }
  const mergedSettings = deepmerge<Settings, Partial<Settings>>(createDefaultSettings(), currentSettings, {
    arrayMerge: (_target, source) => source,
  })
  const parsedSettings = SettingsSchema.safeParse(mergedSettings)
  return parsedSettings.success ? parsedSettings.data : mergedSettings
}
