import { describe, expect, it } from 'vitest'
import { getProviderDefinition } from '../index'
import { cysuoProvider } from './cysuo'

describe('Cysuo provider definition', () => {
  it('registers with the expected defaults', () => {
    expect(getProviderDefinition('cysuo')).toBeDefined()
    expect(cysuoProvider.defaultSettings?.apiHost).toBe('https://api.cysuo.com/v1')
    expect(cysuoProvider.modelsDevProviderId).toBe('cysuo')
    expect(cysuoProvider.curatedModelIds).toHaveLength(5)
    expect(cysuoProvider.defaultSettings?.models?.map((m) => m.modelId)).toEqual([
      'deepseek-v4.1-flash-1017',
      'deepseek-v4.1-flash',
      'glm-5.4',
      'glm-5.3',
      'MiniMax-M4',
    ])
  })

  it('advertises vision only on the multimodal models', () => {
    const models = cysuoProvider.defaultSettings?.models ?? []
    const withVision = models
      .filter((m) => m.capabilities?.includes('vision'))
      .map((m) => m.modelId)
      .sort((a, b) => a.localeCompare(b))
    expect(withVision).toEqual(['deepseek-v4.1-flash', 'deepseek-v4.1-flash-1017', 'glm-5.4', 'MiniMax-M4'])
  })
})
