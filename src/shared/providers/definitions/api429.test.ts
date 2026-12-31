import { describe, expect, it } from 'vitest'
import { getProviderDefinition, getSystemProviders } from '../index'
import { api429Provider } from './api429'

describe('API429 provider definition', () => {
  it('registers API429 provider with expected default settings', () => {
    expect(getProviderDefinition('api429')).toBeDefined()
    expect(api429Provider.id).toBe('api429')
    expect(api429Provider.defaultSettings?.apiHost).toBe('https://gateway.api429.com/v1')
    expect(api429Provider.defaultSettings?.models?.map((m) => m.modelId)).toContain('claude-sonnet-5-6')
    expect(api429Provider.defaultSettings?.models?.map((m) => m.modelId)).toContain('gemini-3.8-flash')
  })

  it('includes api429 in system providers', () => {
    const systemProviderIds = getSystemProviders().map((provider) => provider.id)
    expect(systemProviderIds).toContain('api429')
  })
})
