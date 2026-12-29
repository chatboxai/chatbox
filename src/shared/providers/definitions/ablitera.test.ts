import { describe, expect, it } from 'vitest'
import { getProviderDefinition, getSystemProviders } from '../index'
import { abliteraProvider } from './ablitera'

describe('Ablitera provider definition', () => {
  it('registers Ablitera with the OpenAI-compatible API host and models', () => {
    expect(getProviderDefinition('ablitera')).toBeDefined()
    expect(abliteraProvider.id).toBe('ablitera')
    expect(abliteraProvider.name).toBe('Ablitera')
    expect(abliteraProvider.defaultSettings?.apiHost).toBe('https://api.ablitera.ai/v1')
    expect(abliteraProvider.defaultSettings?.models?.map((m) => m.modelId)).toContain(
      'deepseek-v4.1-flash-abliterated-fast'
    )
  })

  it('includes Ablitera in the system providers list', () => {
    expect(getSystemProviders().map((p) => p.id)).toContain('ablitera')
  })
})
