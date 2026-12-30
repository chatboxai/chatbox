import { describe, expect, it } from 'vitest'
import { getProviderDefinition, getSystemProviders } from '../index'
import { nodecodeProvider } from './nodecode'

describe('Nodecode provider definition', () => {
  it('registers Nodecode with the OpenAI-compatible API host', () => {
    expect(getProviderDefinition('nodecode')).toBeDefined()
    expect(nodecodeProvider.id).toBe('nodecode')
    expect(nodecodeProvider.defaultSettings?.apiHost).toBe('https://api.nodecode.ai/v1')
  })

  it('ships Cyber v1 default model and system registration', () => {
    const modelIds = nodecodeProvider.defaultSettings?.models?.map((m) => m.modelId)
    expect(modelIds).toContain('nodecode-cyber-v1')
    expect(getSystemProviders().map((p) => p.id)).toContain('nodecode')
  })
})
