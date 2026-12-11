import { describe, expect, it } from 'vitest'
import { ModelProviderEnum, ModelProviderType } from '../../types'
import { getProviderDefinition, getSystemProviders } from '../index'
import { VUTO_API_HOST, vutoProvider } from './vuto'

describe('Vuto provider definition', () => {
  it('registers Vuto with expected defaults and URLs', () => {
    expect(getProviderDefinition(ModelProviderEnum.Vuto)).toBeDefined()
    expect(vutoProvider.id).toBe('vuto')
    expect(vutoProvider.type).toBe(ModelProviderType.OpenAI)
    expect(vutoProvider.urls).toEqual({
      website: 'https://vuto.ai',
      apiKey: 'https://vuto.ai/console/keys',
      docs: 'https://vuto.ai/developers',
    })
    expect(vutoProvider.defaultSettings?.apiHost).toBe(VUTO_API_HOST)
    expect(vutoProvider.defaultSettings?.apiPath).toBe('/chat/completions')
    expect(vutoProvider.defaultSettings?.models).toEqual([
      {
        modelId: 'vuto-2',
        nickname: 'Vuto 2',
        capabilities: ['reasoning', 'tool_use', 'vision'],
        contextWindow: 524_288,
        maxOutput: 16_384,
      },
    ])
  })

  it('includes Vuto in the system providers list', () => {
    expect(getSystemProviders().map((provider) => provider.id)).toContain('vuto')
  })

  it('formats display names with nickname fallback', () => {
    expect(vutoProvider.getDisplayName?.('vuto-2', vutoProvider.defaultSettings)).toBe('Vuto (Vuto 2)')
    expect(vutoProvider.getDisplayName?.('vuto-2', undefined)).toBe('Vuto (vuto-2)')
  })
})
