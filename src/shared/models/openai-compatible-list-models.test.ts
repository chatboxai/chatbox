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
              supported_parameters: ['tools', 'reasoning_effort'],
              supported_reasoning_efforts: ['low', 'max'],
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
        reasoningParameters: ['reasoning_effort'],
        reasoningEfforts: ['low', 'max'],
        capabilities: ['vision', 'reasoning', 'tool_use'],
      },
      { modelId: 'text-model', type: 'chat', capabilities: [], reasoningParameters: [] },
      { modelId: 'vision-only-catalog', type: 'chat' },
      { modelId: 'plain-model', type: 'chat' },
    ])
  })

  it('marks embedding models by id', async () => {
    const customFetch = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ data: [{ id: 'text-embedding-3-small' }, { id: 'nomic-embed-text' }, { id: 'gpt-4.1' }] })
        )
      )
    const models = await fetchRemoteModels(
      { apiHost: 'https://example.test/v1', apiKey: 'key', customFetch },
      {} as ModelDependencies
    )
    expect(models).toEqual([
      { modelId: 'text-embedding-3-small', type: 'embedding' },
      { modelId: 'nomic-embed-text', type: 'embedding' },
      { modelId: 'gpt-4.1', type: 'chat' },
    ])
  })
})
