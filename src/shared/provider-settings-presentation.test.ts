import { describe, expect, it } from 'vitest'
import { getVisibleSettingsProviders, isSettingsProviderActivated } from './provider-settings-presentation'
import type { ProviderSettings as ProviderConfig, Settings } from './types'

type ProviderSettings = Pick<Settings, 'licenseKey' | 'providers'>
const model = { modelId: 'test-model' }

describe('provider settings presentation', () => {
  it('keeps Chatbox first, configured/custom next, and unconfigured popular providers last', () => {
    const providers = [
      { id: 'openai' },
      { id: 'azure' },
      { id: 'chatbox-ai' },
      { id: 'deepseek' },
      { id: 'longcat' },
      { id: 'custom-empty', isCustom: true },
    ]
    expect(getVisibleSettingsProviders(providers, new Set(['azure'])).map((provider) => provider.id)).toEqual([
      'chatbox-ai',
      'azure',
      'custom-empty',
      'openai',
      'deepseek',
    ])
  })

  it('reveals uncommon providers only after configuration and hides them again when cleared', () => {
    const provider = { id: 'longcat' }
    const cases: [ProviderConfig, boolean][] = [
      [{}, false],
      [{ models: [model] }, false],
      [{ apiKey: 'key' }, true],
      [{ apiKey: '' }, false],
    ]
    for (const [config, visible] of cases) {
      const settings: ProviderSettings = { providers: { longcat: { ...config } } }
      const activated = isSettingsProviderActivated(provider, settings, 'mobile')
      expect(getVisibleSettingsProviders([provider], new Set(activated ? [provider.id] : []))).toHaveLength(
        visible ? 1 : 0
      )
    }
  })

  it('requires both Bedrock credentials', () => {
    const provider = { id: 'bedrock' }
    expect(isSettingsProviderActivated(provider, { providers: { bedrock: { accessKey: 'access' } } }, 'mobile')).toBe(
      false
    )
    expect(isSettingsProviderActivated(provider, { providers: { bedrock: { secretKey: 'secret' } } }, 'mobile')).toBe(
      false
    )
    expect(
      isSettingsProviderActivated(
        provider,
        { providers: { bedrock: { accessKey: 'access', secretKey: 'secret' } } },
        'mobile'
      )
    ).toBe(true)
  })

  it('requires models for custom providers but keeps unconfigured custom entries visible', () => {
    const provider = { id: 'custom-test', isCustom: true }
    expect(isSettingsProviderActivated(provider, { providers: { 'custom-test': { apiKey: 'key' } } }, 'mobile')).toBe(
      false
    )
    expect(isSettingsProviderActivated(provider, { providers: { 'custom-test': { models: [model] } } }, 'mobile')).toBe(
      true
    )
    expect(getVisibleSettingsProviders([provider], new Set())).toEqual([provider])
  })

  it.each(['ollama', 'lm-studio', 'rapid-mlx'])('activates %s with a saved model list', (id) => {
    expect(isSettingsProviderActivated({ id }, { providers: { [id]: { models: [model] } } }, 'mobile')).toBe(true)
  })

  it('uses the Chatbox license and respects mobile OAuth limitations', () => {
    expect(isSettingsProviderActivated({ id: 'chatbox-ai' }, { licenseKey: 'license' }, 'mobile')).toBe(true)
    const settings: ProviderSettings = {
      providers: {
        openai: { activeAuthMode: 'oauth', oauth: { accessToken: 'token' } },
        'openai-responses': { activeAuthMode: 'oauth' },
      },
    }
    expect(isSettingsProviderActivated({ id: 'openai-responses' }, settings, 'desktop')).toBe(true)
    expect(isSettingsProviderActivated({ id: 'openai-responses' }, settings, 'mobile')).toBe(false)
  })
})
