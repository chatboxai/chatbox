import { createDefaultSettings, getDefaultDocumentParser } from '@chatbox/core/domain/settings'
import { describe, expect, it } from 'vitest'
import { settings as getDefaultSettings, newConfigs } from './defaults'
import { getModel } from './providers'
import { ModelProviderType, type Settings } from './types'
import type { ModelDependencies } from './types/adapters'
import { CHATBOX_AI_ENABLED, ONBOARDING_ENABLED } from './open-build'

describe('open build out-of-the-box defaults', () => {
  it('keeps Chatbox AI promos and onboarding disabled', () => {
    expect(CHATBOX_AI_ENABLED).toBe(false)
    expect(ONBOARDING_ENABLED).toBe(false)
  })

  it('enables native Responses search and free Bing search without a Chatbox AI license', () => {
    const defaults = createDefaultSettings()
    expect(defaults.extension.webSearch.nativeResponsesSearch).toBe(true)
    expect(defaults.extension.webSearch.provider).toBe('bing')
    expect(defaults.extension.webSearch.fallbackProvider).toBe('none')
    expect(getDefaultDocumentParser({ isDesktopLike: false })).toEqual({ type: 'local' })
  })

  it('treats custom provider chat models without explicit capabilities as tool-capable (Python ready)', () => {
    const defaults = getDefaultSettings()
    const settings: Settings = {
      ...defaults,
      providers: {
        ...defaults.providers,
        'custom-relay': {
          apiKey: 'test',
          apiHost: 'https://relay.example/v1',
          models: [{ modelId: 'some-model' }],
        },
      },
      customProviders: [
        { id: 'custom-relay', name: 'Custom Relay', type: ModelProviderType.OpenAIResponses, isCustom: true },
      ],
    }
    const deps = {
      request: { apiRequest: () => Promise.reject(new Error('not called')), fetchWithOptions: () => Promise.reject() },
      storage: {},
      sentry: {},
      getRemoteConfig: () => ({}),
      platformType: 'mobile',
    } as unknown as ModelDependencies
    const model = getModel({ provider: 'custom-relay', modelId: 'some-model' }, settings, newConfigs(), deps)
    expect(model.isSupportToolUse('agent')).toBe(true)
    expect(model.isSupportToolUse('web-browsing')).toBe(true)
  })
})
