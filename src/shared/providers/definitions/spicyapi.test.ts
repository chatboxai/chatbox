import { describe, expect, it } from 'vitest'
import { getProviderDefinition, getSystemProviders } from '../index'
import { spicyapiProvider } from './spicyapi'

describe('SpicyAPI provider definition', () => {
  it('registers SpicyAPI provider with expected default settings', () => {
    expect(getProviderDefinition('spicyapi')).toBeDefined()
    expect(spicyapiProvider.id).toBe('spicyapi')
    expect(spicyapiProvider.defaultSettings?.apiHost).toBe('https://api.spicyapi.ai/v1')
    expect(spicyapiProvider.defaultSettings?.models?.map((m) => m.modelId)).toContain('deepseek/v4.1-flash/chat')
    expect(spicyapiProvider.defaultSettings?.models?.map((m) => m.modelId)).toContain('openai/gpt-5.4/chat')
  })

  it('includes spicyapi in system providers', () => {
    const systemProviderIds = getSystemProviders().map((provider) => provider.id)
    expect(systemProviderIds).toContain('spicyapi')
  })
})
