import { describe, expect, it, vi } from 'vitest'
import { settings as getDefaultSettings, newConfigs } from '../../defaults'
import { aiProviderNameHash } from '../../models'
import {
  FEATURED_PROVIDER_IDS,
  getVisibleSettingsProviders,
  isSettingsProviderActivated,
} from '../../provider-settings-presentation'
import { ModelProviderEnum, type Settings } from '../../types'
import type { ModelDependencies } from '../../types/adapters'
import { getModel, getProviderDefinition, getSystemProviders } from '../index'
import Protoface from './models/protoface'
import { protofaceProvider } from './protoface'

const modelIds = ['deepseek/deepseek-v4.1-flash-1214', 'moonshotai/kimi-k3.1-pro', 'z-ai/glm-5.3', 'z-ai/glm-5.3-flash']

function createDependencies(): ModelDependencies {
  return {
    request: { apiRequest: vi.fn(), fetchWithOptions: vi.fn() },
    storage: { saveImage: vi.fn(), getImage: vi.fn() },
    sentry: { captureException: vi.fn(), withScope: vi.fn() },
    getRemoteConfig: vi.fn(),
    platformType: 'desktop',
  }
}

function createModel(
  modelId: string,
  dependencies: ModelDependencies,
  options: { apiHost?: string; stream?: boolean } = {}
) {
  const globalSettings: Settings = {
    ...getDefaultSettings(),
    providers: { protoface: { apiKey: 'test-key', apiHost: options.apiHost, useProxy: true } },
  }
  const model = getModel(
    { provider: ModelProviderEnum.Protoface, modelId, maxTokens: 128, stream: options.stream },
    globalSettings,
    newConfigs(),
    dependencies
  )
  if (!(model instanceof Protoface)) throw new Error('Protoface factory returned a different model')
  return model
}

describe('Protoface provider', () => {
  it('registers the current four-model catalog and verified limits', () => {
    expect(getProviderDefinition(ModelProviderEnum.Protoface)).toBe(protofaceProvider)
    expect(aiProviderNameHash[ModelProviderEnum.Protoface]).toBe('Protoface API')
    const models = protofaceProvider.defaultSettings?.models ?? []
    expect(models.map((model) => model.modelId)).toEqual(modelIds)
    expect(models.map((model) => model.contextWindow)).toEqual([1_048_576, 1_048_576, 1_048_576, 1_048_576])
    expect(models.map((model) => model.maxOutput)).toEqual([1_048_576, 131_072, 1_048_576, 196_608])
    expect(models[2].capabilities).not.toContain('vision')
    expect(models.filter((model) => model.capabilities?.includes('vision')).map((model) => model.modelId)).toEqual([
      modelIds[0],
      modelIds[1],
      modelIds[3],
    ])
  })

  it('appears in More Providers and the settings list after a key is configured', () => {
    const providers = getSystemProviders()
    const provider = providers.find((candidate) => candidate.id === ModelProviderEnum.Protoface)
    expect(provider?.name).toBe('Protoface')
    expect(FEATURED_PROVIDER_IDS).not.toContain(ModelProviderEnum.Protoface)
    expect(isSettingsProviderActivated({ id: 'protoface' }, { providers: {} }, 'desktop')).toBe(false)
    expect(
      isSettingsProviderActivated({ id: 'protoface' }, { providers: { protoface: { apiKey: 'test-key' } } }, 'desktop')
    ).toBe(true)
    expect(getVisibleSettingsProviders(providers, new Set(['protoface']))).toContainEqual(provider)
  })

  it.each(modelIds)('sends %s through the built-in factory and OpenAI-compatible transport', async (modelId) => {
    const dependencies = createDependencies()
    const apiRequest = vi.mocked(dependencies.request.apiRequest)
    apiRequest.mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 'chat-1',
          object: 'chat.completion',
          created: 1,
          model: modelId,
          choices: [{ index: 0, message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
        { headers: { 'content-type': 'application/json' } }
      )
    )
    const model = createModel(modelId, dependencies, { stream: false })
    expect(model).toBeInstanceOf(Protoface)
    await model.chat([{ role: 'user', content: 'Hi' }], {})
    const request = apiRequest.mock.calls[0][0]
    expect(request.url).toBe('https://llm.protoface.com/v1/chat/completions')
    expect(new Headers(request.headers as HeadersInit).get('authorization')).toBe('Bearer test-key')
    expect(request.useProxy).toBe(true)
    const body = JSON.parse(String(request.body))
    expect(body).toMatchObject({ model: modelId, max_tokens: 128 })
    expect(body.stream).not.toBe(true)
  })

  it('preserves a configured API host and terminates a held-open stream at DONE', async () => {
    const dependencies = createDependencies()
    const onCancel = vi.fn()
    const encoder = new TextEncoder()
    vi.mocked(dependencies.request.apiRequest).mockResolvedValue(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (const chunk of [
              'data: {"id":"chat-1","object":"chat.completion.chunk","created":1,"model":"test-model","choices":[{"index":0,"delta":{"content":"Hello"},"finish_reason":null}]}\n\n',
              'data: {"id":"chat-1","object":"chat.completion.chunk","created":1,"model":"test-model","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
              'data: [DONE]\n\n',
            ]) {
              controller.enqueue(encoder.encode(chunk))
            }
          },
          cancel: onCancel,
        }),
        { headers: { 'content-type': 'text/event-stream' } }
      )
    )
    const model = createModel(modelIds[0], dependencies, { apiHost: ' https://gateway.example.com/v1/ ', stream: true })
    const parts = []
    for await (const part of model.chatStream([{ role: 'user', content: 'Hi' }], {})) parts.push(part)
    expect(parts).toContainEqual(expect.objectContaining({ type: 'text-delta', text: 'Hello' }))
    expect(parts).toContainEqual(expect.objectContaining({ type: 'finish', finishReason: 'stop' }))
    expect(vi.mocked(dependencies.request.apiRequest).mock.calls[0][0].url).toBe(
      'https://gateway.example.com/v1/chat/completions'
    )
    await vi.waitFor(() => expect(onCancel).toHaveBeenCalledOnce())
  })

  it('fetches models at the configured versioned endpoint', async () => {
    const dependencies = createDependencies()
    const apiRequest = vi.mocked(dependencies.request.apiRequest)
    apiRequest.mockResolvedValue(new Response(JSON.stringify({ data: modelIds.map((id) => ({ id })) })))
    const models = await createModel(modelIds[0], dependencies).listModels()
    expect(models.map((model) => model.modelId)).toEqual(modelIds)
    expect(apiRequest.mock.calls[0][0].url).toBe('https://llm.protoface.com/v1/models')
    expect(new Headers(apiRequest.mock.calls[0][0].headers as HeadersInit).get('authorization')).toBe('Bearer test-key')
  })
})
