import { describe, expect, it, vi } from 'vitest'
import type { ModelDependencies } from '../types/adapters'
import { fetchRemoteModels } from './openai-compatible'

describe('fetchRemoteModels', () => {
  it('reports capabilities only for entries that declare modalities and supported parameters', async () => {
    const customFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [
            {
              id: 'vendor/model',
              context_length: 131072,
              architecture: { input_modalities: ['text', 'image'] },
              supported_parameters: ['tools', 'reasoning'],
            },
            {
              id: 'text-model',
              architecture: { input_modalities: ['text'] },
              supported_parameters: ['temperature'],
            },
            { id: 'vision-only-catalog', architecture: { input_modalities: ['text', 'image'] } },
            { id: 'plain-model' },
          ],
        })
      )
    )
    const models = await fetchRemoteModels(
      { apiHost: 'https://example.test/v1', apiKey: 'key', customFetch },
      {} as ModelDependencies
    )
    expect(models).toEqual([
      {
        modelId: 'vendor/model',
        type: 'chat',
        contextWindow: 131072,
        capabilities: ['vision', 'reasoning', 'tool_use'],
      },
      { modelId: 'text-model', type: 'chat', capabilities: [] },
      { modelId: 'vision-only-catalog', type: 'chat' },
      { modelId: 'plain-model', type: 'chat' },
    ])
  })
})
