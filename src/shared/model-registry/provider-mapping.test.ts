import { describe, expect, it } from 'vitest'
import '../providers/builtin-registration'
import { getAllProviders } from '../providers/registry'
import { getChatboxProviderIds, getModelsDevProviderGroups, getModelsDevProviderId } from './provider-mapping'
import { transformFullResponse } from './transform'
import type { ModelsDevModelEntry } from './types'

function modelsDevEntry(id: string): ModelsDevModelEntry {
  return {
    id,
    name: id,
    family: 'gpt',
    reasoning: false,
    tool_call: true,
    structured_output: true,
    open_weights: false,
    modalities: { input: ['text'], output: ['text'] },
    limit: { context: 128_000, output: 16_384 },
    cost: { input: 1, output: 10 },
    release_date: '2026-01-01',
  }
}

describe('models.dev provider mapping', () => {
  it('reads each provider definition’s models.dev id', () => {
    for (const definition of getAllProviders()) {
      expect(getModelsDevProviderId(definition.id)).toBe(definition.modelsDevProviderId)
    }
    expect(getModelsDevProviderId('openai')).toBe('openai')
    expect(getModelsDevProviderId('ollama')).toBeUndefined()
    expect(getModelsDevProviderId('not-a-provider')).toBeUndefined()
  })

  it('groups every Chatbox provider that shares a models.dev catalog', () => {
    expect(getChatboxProviderIds('openai').sort()).toEqual(['openai', 'openai-responses'])
    const groups = getModelsDevProviderGroups()
    const declared = getAllProviders().filter((definition) => definition.modelsDevProviderId)
    expect([...groups.values()].flat().sort()).toEqual(declared.map((definition) => definition.id).sort())
  })

  it('assigns a fetched catalog to every provider that declares it', () => {
    const registry = transformFullResponse({
      openai: {
        id: 'openai',
        name: 'OpenAI',
        doc: 'https://platform.openai.com/docs',
        models: { 'gpt-test': modelsDevEntry('gpt-test') },
      },
      'unmapped-catalog': {
        id: 'unmapped-catalog',
        name: 'Unmapped',
        doc: 'https://example.com',
        models: { 'x-test': modelsDevEntry('x-test') },
      },
    })
    expect(registry.openai?.['gpt-test']?.contextWindow).toBe(128_000)
    expect(registry['openai-responses']?.['gpt-test']?.contextWindow).toBe(128_000)
    expect(Object.values(registry).some((models) => 'x-test' in models)).toBe(false)
  })
})
