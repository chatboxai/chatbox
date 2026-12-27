import { describe, expect, it } from 'vitest'
import { mergeServiceModels, serviceModelsChanged } from './provider-models'

describe('mergeServiceModels', () => {
  it('appends new models with their detected type', () => {
    expect(
      mergeServiceModels(undefined, [
        { modelId: 'qwen3:8b', kind: 'chat' },
        { modelId: 'nomic-embed-text', kind: 'embedding' },
      ])
    ).toEqual([
      { modelId: 'qwen3:8b', type: 'chat' },
      { modelId: 'nomic-embed-text', type: 'embedding' },
    ])
  })

  it('keeps existing entries, their order and user settings', () => {
    const existing = [
      { modelId: 'gemma3:4b', nickname: 'Gemma', capabilities: ['vision' as const] },
      { modelId: 'removed-from-service', type: 'chat' as const },
    ]
    expect(mergeServiceModels(existing, [{ modelId: 'gemma3:4b', kind: 'chat' }])).toEqual([
      { ...existing[0], type: 'chat' },
      existing[1],
    ])
  })

  it('marks an untyped existing entry as embedding when the service reports it', () => {
    expect(mergeServiceModels([{ modelId: 'bge-m3' }], [{ modelId: 'bge-m3', kind: 'embedding' }])).toEqual([
      { modelId: 'bge-m3', type: 'embedding' },
    ])
  })

  it('does not override a type the user chose', () => {
    expect(
      mergeServiceModels([{ modelId: 'bge-m3', type: 'chat' }], [{ modelId: 'bge-m3', kind: 'embedding' }])
    ).toEqual([{ modelId: 'bge-m3', type: 'chat' }])
  })
})

describe('serviceModelsChanged', () => {
  it('is false when the saved list already covers the service', () => {
    expect(serviceModelsChanged([{ modelId: 'qwen3:8b', type: 'chat' }], [{ modelId: 'qwen3:8b', kind: 'chat' }])).toBe(
      false
    )
  })

  it('ignores load state and running context, which change without the model changing', () => {
    const saved = [{ modelId: 'qwen3:8b', type: 'chat' as const, contextWindow: 40960 }]
    expect(
      serviceModelsChanged(saved, [
        { modelId: 'qwen3:8b', kind: 'chat', contextWindow: 40960, loaded: true, runtimeContextWindow: 4096 },
      ])
    ).toBe(false)
    expect(
      mergeServiceModels(saved, [
        { modelId: 'qwen3:8b', kind: 'chat', contextWindow: 40960, loaded: true, runtimeContextWindow: 4096 },
      ])
    ).toEqual(saved)
  })

  it('is true for new models or newly detected embedding models', () => {
    expect(serviceModelsChanged([], [{ modelId: 'qwen3:8b', kind: 'chat' }])).toBe(true)
    expect(serviceModelsChanged([{ modelId: 'bge-m3' }], [{ modelId: 'bge-m3', kind: 'embedding' }])).toBe(true)
  })
})

describe('reported metadata refresh', () => {
  it('refreshes facts for existing models while preserving nicknames', () => {
    const existing = [
      { modelId: 'qwen3:0.6b', nickname: 'Small model', capabilities: ['vision' as const], contextWindow: 8192 },
    ]
    const discovered = [
      {
        modelId: 'qwen3:0.6b',
        kind: 'chat' as const,
        capabilities: ['tool_use' as const, 'reasoning' as const],
        contextWindow: 40960,
      },
    ]
    const merged = mergeServiceModels(existing, discovered)
    expect(merged[0]).toEqual({
      ...existing[0],
      type: 'chat',
      capabilities: ['tool_use', 'reasoning'],
      contextWindow: 40960,
    })
    expect(serviceModelsChanged(existing, discovered)).toBe(true)
    expect(serviceModelsChanged(merged, discovered)).toBe(false)
  })
  it('clears stale capabilities on explicit negative metadata, but preserves them on unknown metadata', () => {
    const existing = [{ modelId: 'model', capabilities: ['tool_use' as const] }]
    expect(
      mergeServiceModels(existing, [{ modelId: 'model', kind: 'chat', capabilities: [] }])[0].capabilities
    ).toEqual([])
    expect(mergeServiceModels(existing, [{ modelId: 'model', kind: 'chat' }])[0].capabilities).toEqual(['tool_use'])
  })
})
