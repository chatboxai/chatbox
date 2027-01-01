import { describe, expect, it, vi } from 'vitest'
import { settings as getDefaultSettings, newConfigs } from '../../defaults'
import type { ModelDependencies } from '../../types/adapters'
import { getModel, getProviderDefinition } from '../index'
import { mergeReportedModels } from '../model-config'
import type Hostlinku from './models/hostlinku'

function setup(modelId = 'deepseek-v4-1-flash', { stream = false, apiKey = 'test-key' } = {}) {
  const apiRequest = vi.fn<ModelDependencies['request']['apiRequest']>()
  const dependencies: ModelDependencies = {
    platformType: 'mobile',
    request: { apiRequest, fetchWithOptions: vi.fn() },
    storage: { saveImage: vi.fn(), getImage: vi.fn() },
    sentry: { captureException: vi.fn(), withScope: vi.fn() },
    getRemoteConfig: vi.fn(),
  }
  const settings = getDefaultSettings()
  settings.providers = { ...settings.providers, hostlinku: { apiKey, useProxy: true } }
  const model = getModel({ provider: 'hostlinku', modelId, stream }, settings, newConfigs(), dependencies) as Hostlinku
  return { apiRequest, model }
}

describe('Hostlinku', () => {
  it('includes Priority and Serverless chat models with their own limits and capabilities', () => {
    const models = getProviderDefinition('hostlinku')?.defaultSettings?.models ?? []
    expect(new Set(models.map((model) => model.modelId)).size).toBe(models.length)
    expect(models.find((m) => m.modelId === 'deepseek-v4-1-flash')).toMatchObject({
      contextWindow: 1_048_576,
      maxOutput: 393_216,
      capabilities: expect.arrayContaining(['vision', 'reasoning', 'tool_use']),
    })
    expect(models.find((m) => m.modelId === 'ultramarine-1-flash')).toMatchObject({
      capabilities: ['vision', 'reasoning'],
      maxOutput: 131_072,
    })
    expect(models.some((m) => m.modelId === 'gpt-6-3-astra')).toBe(false)
  })

  it('does not request the catalog before a key is configured', async () => {
    const { model, apiRequest } = setup('glm-5-3', { apiKey: '' })
    expect(await model.listModels()).toEqual([])
    expect(apiRequest).not.toHaveBeenCalled()
  })

  it('uses the tier of each model and leaves manually saved entries alone on refresh', async () => {
    const { apiRequest, model } = setup()
    apiRequest.mockResolvedValueOnce(
      Response.json({
        service_mode: 'performance',
        data: [
          { id: 'glm-5-3', service_mode: 'priority', capabilities: ['function_calling', 'reasoning', 'streaming'] },
          { id: 'glm-5-4', service_mode: 'serverless', context_window: 1048576, max_output_tokens: 131072 },
          { id: 'gpt-6-3-astra', service_mode: 'performance' },
          { id: 'unknown' },
          { id: 'glm-5-4', service_mode: 'serverless' },
          { id: '', service_mode: 'priority' },
          null,
        ],
      })
    )
    const models = await model.listModels()
    expect(apiRequest).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        method: 'GET',
        url: 'https://api.hostlinku.com/v1/models',
        headers: { Authorization: 'Bearer test-key' },
        useProxy: true,
      })
    )
    expect(models).toMatchObject([
      { modelId: 'glm-5-3', capabilities: expect.arrayContaining(['tool_use', 'reasoning']) },
      { modelId: 'glm-5-4', contextWindow: 1_048_576, maxOutput: 131_072 },
    ])
    const saved = { modelId: 'gpt-6-3-astra', nickname: 'Personal' }
    expect(mergeReportedModels([saved], models)).toEqual([saved, ...models])
  })

  it('streams a Priority response through the mobile request adapter', async () => {
    const { model, apiRequest } = setup('deepseek-v4-1-flash', { stream: true })
    const event = (content: string, finish: string | null) => {
      const chunk = { choices: [{ index: 0, delta: { content }, finish_reason: finish }] }
      return 'data: ' + JSON.stringify(chunk) + '\n\n'
    }
    const body = event('hi', null) + event('', 'stop') + 'data: [DONE]\n\n'
    apiRequest.mockResolvedValueOnce(new Response(body, { headers: { 'content-type': 'text/event-stream' } }))
    const result = await model.chat([{ role: 'user', content: 'hello' }], {})
    expect(result.contentParts).toEqual([{ type: 'text', text: 'hi' }])
    expect(JSON.parse(String(apiRequest.mock.calls[0][0].body))).toMatchObject({
      model: 'deepseek-v4-1-flash',
      stream: true,
    })
  })

  it('sends chat requests using the selected model ID and API key', async () => {
    const { apiRequest, model } = setup('glm-5-4')
    apiRequest.mockResolvedValueOnce(
      Response.json({
        id: 'chat-test',
        object: 'chat.completion',
        created: 1,
        model: 'glm-5-4',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })
    )
    const result = await model.chat([{ role: 'user', content: 'hello' }], {})
    expect(result.contentParts).toEqual([{ type: 'text', text: 'ok' }])
    const [request] = apiRequest.mock.calls[0]
    expect(request).toMatchObject({
      url: 'https://api.hostlinku.com/v1/chat/completions',
      method: 'POST',
      headers: expect.objectContaining({ authorization: 'Bearer test-key' }),
      useProxy: true,
    })
    expect(JSON.parse(String(request.body)).model).toBe('glm-5-4')
  })
})
