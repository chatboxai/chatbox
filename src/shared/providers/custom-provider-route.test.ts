import { describe, expect, it, vi } from 'vitest'
import { settings as defaults, newConfigs } from '../defaults'
import { ModelProviderType, type ProviderSettings, type Settings } from '../types'
import type { ModelDependencies } from '../types/adapters'
import {
  customProviderApiTypes,
  customProviderEndpointTypes,
  resolveCustomProviderRoute,
  settingsWithModelApiStyle,
} from './api-style'
import CustomClaude from './definitions/models/custom-claude'
import CustomOpenAI from './definitions/models/custom-openai'
import { getModel } from './index'

const dependencies: ModelDependencies = {
  platformType: 'desktop',
  request: { apiRequest: vi.fn(), fetchWithOptions: vi.fn() },
  storage: { saveImage: vi.fn(), getImage: vi.fn() },
  sentry: { captureException: vi.fn(), withScope: vi.fn() },
  getRemoteConfig: () => ({}),
}

function settingsWith(providerSettings: ProviderSettings): Settings {
  return {
    ...defaults(),
    customProviders: [
      { id: 'relay', name: 'Relay', type: ModelProviderType.OpenAI, isCustom: true, directoryListingId: 'site-1' },
    ],
    providers: {
      relay: {
        apiKey: 'k',
        apiHost: 'https://api.relay.example',
        apiPath: '/v1/chat/completions',
        ...providerSettings,
      },
    },
  }
}

const models = [{ modelId: 'gpt-6.2' }, { modelId: 'claude-opus-5', apiStyle: 'anthropic' as const }]

describe('custom provider per-model API format', () => {
  it('calls a model through the endpoint of its API format', () => {
    const settings = settingsWith({ models, endpoints: { claude: { apiHost: 'https://claude.relay.example' } } })
    const claude = getModel({ provider: 'relay', modelId: 'claude-opus-5' }, settings, newConfigs(), dependencies)
    expect(claude).toBeInstanceOf(CustomClaude)
    expect(claude.apiStyle).toBe('anthropic')
    expect(claude.getRequestBaseURL?.()).toContain('claude.relay.example')
    expect(claude.directoryListingId).toBe('site-1')

    const openai = getModel({ provider: 'relay', modelId: 'gpt-6.2' }, settings, newConfigs(), dependencies)
    expect(openai).toBeInstanceOf(CustomOpenAI)
    expect(openai.apiStyle).toBe('openai')
    expect(openai.getRequestBaseURL?.()).toContain('api.relay.example')
  })

  it('uses the primary format and host when the format has no endpoint', () => {
    const settings = settingsWith({ models })
    const model = getModel({ provider: 'relay', modelId: 'claude-opus-5' }, settings, newConfigs(), dependencies)
    expect(model).toBeInstanceOf(CustomOpenAI)
    expect(model.apiStyle).toBe('openai')
    expect(model.getRequestBaseURL?.()).toContain('api.relay.example')
  })

  it('keeps the primary path off a secondary endpoint', () => {
    const route = resolveCustomProviderRoute({
      primaryType: ModelProviderType.OpenAI,
      providerSetting: { endpoints: { 'openai-responses': { apiHost: ' https://r.example ' } } },
      apiHost: 'https://api.example',
      apiPath: '/v1/chat/completions',
      model: { modelId: 'm', apiStyle: 'openai-responses' },
    })
    expect(route).toMatchObject({ type: ModelProviderType.OpenAIResponses, apiHost: 'https://r.example', apiPath: '' })
  })

  it('lists the primary format first, then formats with a host', () => {
    expect(
      customProviderApiTypes(ModelProviderType.Claude, {
        endpoints: { openai: { apiHost: 'https://a' }, gemini: { apiHost: '' }, claude: { apiHost: 'https://c' } },
      })
    ).toEqual([ModelProviderType.Claude, ModelProviderType.OpenAI])
    expect(customProviderApiTypes(undefined, undefined)).toEqual([ModelProviderType.OpenAI])
  })

  it('lists added endpoints for editing even before they have a host', () => {
    const providerSetting = {
      endpoints: { claude: { apiHost: '' }, gemini: { apiHost: 'https://g' }, openai: { apiHost: 'https://o' } },
    }
    expect(customProviderEndpointTypes(ModelProviderType.OpenAI, providerSetting)).toEqual([
      ModelProviderType.Claude,
      ModelProviderType.Gemini,
    ])
    expect(customProviderApiTypes(ModelProviderType.OpenAI, providerSetting)).toEqual([
      ModelProviderType.OpenAI,
      ModelProviderType.Gemini,
    ])
    expect(customProviderEndpointTypes(ModelProviderType.OpenAI, {})).toEqual([])
  })

  it('routes a model through an API format chosen before it is saved', () => {
    const settings = settingsWith({ models, endpoints: { claude: { apiHost: 'https://claude.relay.example' } } })
    const route = (modelId: string, apiStyle: 'anthropic' | undefined) =>
      getModel(
        { provider: 'relay', modelId },
        settingsWithModelApiStyle(settings, 'relay', modelId, apiStyle),
        newConfigs(),
        dependencies
      )
    expect(route('gpt-6.2', 'anthropic')).toBeInstanceOf(CustomClaude)
    expect(route('new-model', 'anthropic').getRequestBaseURL?.()).toContain('claude.relay.example')
    expect(route('claude-opus-5', undefined)).toBeInstanceOf(CustomOpenAI)
    expect(settings.providers?.relay?.models).toEqual(models)
  })
})
