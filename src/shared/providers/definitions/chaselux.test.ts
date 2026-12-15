import { describe, expect, it } from 'vitest'
import { getProviderDefinition } from '../index'
import { chaseLuxProvider } from './chaselux'

describe('ChaseLux provider', () => {
  it('registers ChaseLux with verified defaults', () => {
    expect(getProviderDefinition('chaselux')).toBe(chaseLuxProvider)
    expect(chaseLuxProvider.defaultSettings?.apiHost).toBe('https://chaselux.com/v1')
    const modelIds = chaseLuxProvider.defaultSettings?.models?.map((model) => model.modelId) ?? []
    expect(modelIds).toContain('claude-opus-5')
    expect(modelIds).toContain('gpt-6.3-astra')
    expect(modelIds).toContain('gemini-4-neon')
  })
})
