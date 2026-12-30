import { describe, expect, it } from 'vitest'
import { getProviderDefinition, getSystemProviders } from '../index'
import { orvadoProvider } from './orvado'

describe('Orvado provider definition', () => {
  it('registers Orvado provider with expected default settings', () => {
    expect(getProviderDefinition('orvado')).toBeDefined()
    expect(orvadoProvider.id).toBe('orvado')
    expect(orvadoProvider.defaultSettings?.apiHost).toBe('https://orvado.dev/v1')
    expect(orvadoProvider.defaultSettings?.models?.map((m) => m.modelId)).toContain('gpt-6-astra')
    expect(orvadoProvider.defaultSettings?.models?.map((m) => m.modelId)).toContain('claude-sonnet-5-5')
    expect(orvadoProvider.defaultSettings?.models?.map((m) => m.modelId)).toContain('gemini-4-hydrogen')
  })

  it('includes orvado in system providers', () => {
    const systemProviderIds = getSystemProviders().map((provider) => provider.id)
    expect(systemProviderIds).toContain('orvado')
  })
})
