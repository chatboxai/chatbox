import { describe, expect, it } from 'vitest'
import { getProviderDefinition, getSystemProviders } from '../index'
import { wowRouterProvider } from './wowrouter'

describe('WowRouter provider definition', () => {
  it('registers WowRouter with the OpenAI-compatible API host', () => {
    expect(getProviderDefinition('wowrouter')).toBeDefined()
    expect(wowRouterProvider.id).toBe('wowrouter')
    expect(wowRouterProvider.defaultSettings?.apiHost).toBe('https://api.wowrouter.org/v1')
  })

  it('ships free and flagship default models', () => {
    const modelIds = wowRouterProvider.defaultSettings?.models?.map((m) => m.modelId)
    expect(modelIds).toContain('deepseek/deepseek-v4.1-flash-free')
    expect(modelIds).toContain('anthropic/claude-sonnet-5.5')
    expect(getSystemProviders().map((p) => p.id)).toContain('wowrouter')
  })
})
