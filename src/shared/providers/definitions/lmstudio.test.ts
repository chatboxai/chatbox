import { describe, expect, it, vi } from 'vitest'
import type { ModelDependencies } from '../../types/adapters'
import type { CreateModelConfig } from '../types'
import { lmStudioProvider } from './lmstudio'
import type LMStudio from './models/lmstudio'

function createModel(
  platformType: ModelDependencies['platformType'],
  useProxy?: boolean,
  request?: ModelDependencies['request']
): LMStudio {
  return lmStudioProvider.createModel({
    settings: { provider: 'lm-studio', modelId: 'local-model' },
    dependencies: { platformType, request } as ModelDependencies,
    providerSetting: { useProxy },
    formattedApiHost: 'http://192.168.1.10:1234',
    model: { modelId: 'local-model' },
  } as CreateModelConfig) as LMStudio
}

describe('LM Studio provider', () => {
  it('uses the native request transport on mobile', () => {
    expect(createModel('mobile').options.useProxy).toBe(true)
  })

  it('preserves the compatibility setting on desktop', () => {
    expect(createModel('desktop', true).options.useProxy).toBe(true)
    expect(createModel('desktop').options.useProxy).toBeUndefined()
  })

  it('lists models with REST metadata', async () => {
    const apiRequest = vi.fn().mockResolvedValue(
      Response.json({
        data: [{ id: 'gemma-3-12b', type: 'vlm', state: 'loaded', max_context_length: 131072 }],
      })
    )
    const model = createModel('desktop', undefined, { apiRequest } as unknown as ModelDependencies['request'])

    expect(await model.listModels()).toEqual([
      { modelId: 'gemma-3-12b', type: 'chat', capabilities: ['vision'], contextWindow: 131072 },
    ])
    expect(apiRequest).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'http://192.168.1.10:1234/api/v0/models', method: 'GET' })
    )
  })

  it('falls back to the OpenAI-compatible list when the REST API is unavailable', async () => {
    const apiRequest = vi
      .fn()
      .mockResolvedValueOnce(new Response('not found', { status: 404 }))
      .mockResolvedValueOnce(Response.json({ object: 'list', data: [{ id: 'gpt-oss-20b', object: 'model' }] }))
    const model = createModel('desktop', undefined, { apiRequest } as unknown as ModelDependencies['request'])

    expect(await model.listModels()).toEqual([{ modelId: 'gpt-oss-20b', type: 'chat' }])
    expect(apiRequest).toHaveBeenLastCalledWith(expect.objectContaining({ url: 'http://192.168.1.10:1234/v1/models' }))
  })
})
