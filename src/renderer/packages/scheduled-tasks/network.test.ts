import { settings } from '@shared/defaults'
import { ModelProviderEnum, ModelProviderType } from '@shared/types'
import { describe, expect, it } from 'vitest'
import { needsNetwork } from './network'

const local = { provider: ModelProviderEnum.Ollama, modelId: 'demo', web: false }

describe('scheduled task network requirements', () => {
  it('uses the current endpoint and search preference, including built-in defaults', () => {
    const config = settings()
    expect(needsNetwork(local, config)).toBe(false)
    expect(needsNetwork({ ...local, web: true }, config)).toBe(true)
    expect(needsNetwork({ ...local, provider: ModelProviderEnum.LMStudio }, config)).toBe(false)
    expect(needsNetwork({ ...local, provider: ModelProviderEnum.ChatboxAI }, config)).toBe(true)
    expect(needsNetwork({ ...local, provider: ModelProviderEnum.OpenAI }, config)).toBe(true)
    config.providers = { [local.provider]: { apiHost: 'http://192.168.1.22:11434' } }
    expect(needsNetwork(local, config)).toBe(true)
    expect(needsNetwork({ ...local, provider: 'missing' }, config)).toBe(true)
  })

  it.each([
    ['http://localhost:1234', false],
    ['http://127.0.0.2:11434/v1', false],
    ['http://[::1]:8080', false],
    ['http://10.0.1.2', true],
    ['https://127.example.com', true],
    ['https://localhost.example.com', true],
    ['https://example.com', true],
    ['invalid', true],
  ] as const)('resolves custom provider %s', (apiHost, expected) => {
    const config = settings()
    config.customProviders = [{ id: 'custom', name: 'Custom', type: ModelProviderType.OpenAI, isCustom: true }]
    config.providers = { custom: { apiHost } }
    expect(needsNetwork({ ...local, provider: 'custom' }, config)).toBe(expected)
  })

  it('uses the model-specific endpoint for a multi-protocol provider', () => {
    const config = settings()
    config.customProviders = [{ id: 'custom', name: 'Custom', type: ModelProviderType.OpenAI, isCustom: true }]
    config.providers = {
      custom: {
        apiHost: 'https://example.com',
        endpoints: { [ModelProviderType.Claude]: { apiHost: 'http://localhost:8000' } },
        models: [{ modelId: 'local', apiStyle: 'anthropic' }],
      },
    }
    expect(needsNetwork({ ...local, provider: 'custom', modelId: 'local' }, config)).toBe(false)
    expect(needsNetwork({ ...local, provider: 'custom', modelId: 'other' }, config)).toBe(true)
  })
})
