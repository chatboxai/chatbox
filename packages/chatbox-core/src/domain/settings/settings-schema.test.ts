import { describe, expect, it } from 'vitest'
import { mergeSettingsWithDefaults } from './merge-settings'
import { createDefaultSettings } from './settings-defaults'
import { decodePersistedSettings, encodePersistedSettings } from './settings-migrations'
import { ProviderSettingsSchema, SettingsSchema } from './settings-schema'

it('keeps audio file transcription opt-in and accepts settings created before it was added', () => {
  const defaults = createDefaultSettings()
  expect(defaults.extension.speechToText).toEqual({ enabled: false, baseUrl: '', model: 'sensevoice', apiKey: '' })
  delete defaults.extension.speechToText
  expect(SettingsSchema.parse(defaults).extension.speechToText).toBeUndefined()
})

describe('mobile haptic preference', () => {
  it('accepts settings without a mobile preference and discards malformed preferences', () => {
    expect(SettingsSchema.parse(createDefaultSettings()).mobileHapticsEnabled).toBeUndefined()
    expect(mergeSettingsWithDefaults({ mobileHapticsEnabled: 'disabled' }).mobileHapticsEnabled).toBeUndefined()
  })

  it.each([true, false])('preserves the %s preference through persistence and default merging', (enabled) => {
    const settings = mergeSettingsWithDefaults({ mobileHapticsEnabled: enabled })
    const persisted = JSON.parse(JSON.stringify(encodePersistedSettings(settings)))
    const restored = decodePersistedSettings(persisted)

    expect(restored).not.toBeNull()
    expect(mergeSettingsWithDefaults(restored?.settings).mobileHapticsEnabled).toBe(enabled)
  })
})

describe('provider model groups', () => {
  it('accepts saved settings without groups and retains groups when present', () => {
    const provider = { models: [{ modelId: 'model' }], excludedModels: ['hidden'] }
    expect(ProviderSettingsSchema.parse(provider)).toEqual(provider)

    const grouped = { ...provider, modelGroups: [{ id: 'basic', modelIds: ['model'] }] }
    expect(ProviderSettingsSchema.parse(JSON.parse(JSON.stringify(grouped)))).toEqual(grouped)
  })

  it('drops malformed groups without discarding the configured models', () => {
    const parsed = ProviderSettingsSchema.parse({
      models: [{ modelId: 'model' }],
      modelGroups: [{ id: 'basic', modelIds: null }],
      excludedModels: ['hidden'],
    })

    expect(parsed).toEqual({ models: [{ modelId: 'model' }], modelGroups: undefined, excludedModels: ['hidden'] })
  })
})

describe('provider model capabilities', () => {
  it('keeps known capabilities when a saved list also has names this client does not know', () => {
    const parsed = ProviderSettingsSchema.parse({
      models: [
        { modelId: 'future', capabilities: ['vision', 'audio', 'tool_use'] },
        { modelId: 'none', capabilities: [] },
        { modelId: 'unknown' },
        { modelId: 'invalid', capabilities: 'vision' },
      ],
    })

    expect(parsed.models?.map((model) => model.capabilities)).toEqual([
      ['vision', 'tool_use'],
      [],
      undefined,
      undefined,
    ])
  })
})
