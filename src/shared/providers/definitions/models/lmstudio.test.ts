import { describe, expect, it } from 'vitest'
import { mapLMStudioNativeModels } from './lmstudio'

describe('mapLMStudioNativeModels', () => {
  it('maps keys, display names and capabilities from the native model list', () => {
    const models = mapLMStudioNativeModels({
      models: [
        {
          type: 'llm',
          key: 'qwen/qwen3-8b',
          display_name: 'Qwen3 8B',
          max_context_length: 40960,
          capabilities: {
            vision: false,
            trained_for_tool_use: true,
            reasoning: { allowed_options: ['off', 'on'], default: 'on' },
          },
        },
      ],
    })

    expect(models).toEqual([
      {
        modelId: 'qwen/qwen3-8b',
        type: 'chat',
        nickname: 'Qwen3 8B',
        contextWindow: 40960,
        capabilities: ['tool_use', 'reasoning'],
        reasoningOptions: ['off', 'on'],
      },
    ])
  })

  it('keeps graded reasoning options and marks embedding models', () => {
    const models = mapLMStudioNativeModels({
      models: [
        {
          type: 'llm',
          key: 'openai/gpt-oss-20b',
          capabilities: {
            trained_for_tool_use: false,
            reasoning: { allowed_options: ['off', 'low', 'medium', 'high'], default: 'medium' },
          },
        },
        {
          type: 'embedding',
          key: 'text-embedding-nomic-embed-text-v1.5',
        },
      ],
    })

    expect(models[0]).toMatchObject({
      modelId: 'openai/gpt-oss-20b',
      type: 'chat',
      capabilities: ['reasoning'],
      reasoningOptions: ['off', 'low', 'medium', 'high'],
    })
    expect(models[1]).toMatchObject({
      modelId: 'text-embedding-nomic-embed-text-v1.5',
      type: 'embedding',
    })
  })

  it('drops decision models and entries without a key', () => {
    expect(
      mapLMStudioNativeModels({
        models: [{ type: 'decision', key: 'internal-router' }, { type: 'llm' }],
      })
    ).toEqual([])
  })
})
