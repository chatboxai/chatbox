import { afterEach, describe, expect, it } from 'vitest'
import { setRuntimeRegistry } from '../model-registry/enrich'
import './builtin-registration'
import type { ProviderModelInfo } from '../types'
import {
  applyReportedModelFacts,
  mergeProviderModelCapabilities,
  mergeReportedModels,
  resolveProviderModelInfo,
} from './model-config'

describe('mergeProviderModelCapabilities', () => {
  const defaultModel: ProviderModelInfo = {
    modelId: 'deepseek-v4-flash',
    nickname: 'DeepSeek V4 Flash',
    capabilities: ['reasoning', 'tool_use'],
    contextWindow: 1_000_000,
    maxOutput: 384_000,
  }

  it('fills capability metadata missing from an older persisted model record', () => {
    expect(
      mergeProviderModelCapabilities(
        {
          modelId: 'deepseek-v4-flash',
          type: 'chat',
          contextWindow: 128_000,
        },
        defaultModel
      )
    ).toEqual({
      modelId: 'deepseek-v4-flash',
      type: 'chat',
      capabilities: ['reasoning', 'tool_use'],
      contextWindow: 128_000,
    })
  })

  it('preserves explicit user capability overrides', () => {
    const storedModel: ProviderModelInfo = {
      modelId: 'deepseek-v4-flash',
      capabilities: [],
      contextWindow: 128_000,
    }

    expect(mergeProviderModelCapabilities(storedModel, defaultModel)).toBe(storedModel)
  })

  it('leaves custom models without built-in defaults unchanged', () => {
    const customModel: ProviderModelInfo = { modelId: 'custom-model', capabilities: ['tool_use'] }

    expect(mergeProviderModelCapabilities(customModel, undefined)).toBe(customModel)
  })
})

describe('shared metadata resolution', () => {
  afterEach(() => setRuntimeRegistry(null))
  it('uses catalog facts over saved metadata, preserves names and types, and retains unknown limits', () => {
    setRuntimeRegistry({
      'test-provider': {
        'test-model': { modelId: 'test-model', type: 'chat', capabilities: [], contextWindow: 32000, maxOutput: 0 },
      },
    })
    const result = resolveProviderModelInfo(
      {
        modelId: 'test-model',
        nickname: 'Mine',
        capabilities: ['vision', 'tool_use'],
        contextWindow: 4096,
        maxOutput: 2048,
      },
      'test-provider'
    )
    expect(result).toMatchObject({ nickname: 'Mine', capabilities: [], contextWindow: 32000, maxOutput: 2048 })
  })
  it('keeps native local metadata when no catalog entry exists', () => {
    setRuntimeRegistry({})
    const model = {
      modelId: 'my-qwen',
      capabilities: ['tool_use' as const, 'reasoning' as const],
      contextWindow: 40960,
    }
    expect(resolveProviderModelInfo(model, 'ollama')).toMatchObject(model)
  })
})

describe('reported model facts', () => {
  it('replaces saved facts with reported ones, including an explicit empty capability list', () => {
    const saved: ProviderModelInfo = {
      modelId: 'model',
      nickname: 'Mine',
      type: 'chat',
      capabilities: ['tool_use', 'vision'],
      contextWindow: 8192,
      maxOutput: 1024,
    }
    expect(
      applyReportedModelFacts(saved, { modelId: 'model', type: 'embedding', capabilities: [], contextWindow: 40960 })
    ).toEqual({ ...saved, capabilities: [], contextWindow: 40960 })
  })
  it('keeps saved facts when the list does not report them', () => {
    const saved: ProviderModelInfo = { modelId: 'model', capabilities: ['tool_use'], contextWindow: 8192 }
    expect(applyReportedModelFacts(saved, { modelId: 'model', contextWindow: 0 })).toEqual(saved)
    expect(applyReportedModelFacts({ modelId: 'model' }, { modelId: 'model', type: 'embedding' })).toEqual({
      modelId: 'model',
      type: 'embedding',
    })
  })
  it('refreshes saved entries in place and appends new reported models', () => {
    expect(
      mergeReportedModels(
        [
          { modelId: 'b', nickname: 'B' },
          { modelId: 'gone', capabilities: ['vision'] },
        ],
        [
          { modelId: 'a', capabilities: ['vision'] },
          { modelId: 'b', capabilities: ['tool_use'] },
          { modelId: 'a', contextWindow: 1000 },
        ]
      )
    ).toEqual([
      { modelId: 'b', nickname: 'B', capabilities: ['tool_use'] },
      { modelId: 'gone', capabilities: ['vision'] },
      { modelId: 'a', capabilities: ['vision'], contextWindow: 1000 },
    ])
  })
})

describe('unknown capabilities', () => {
  afterEach(() => setRuntimeRegistry(null))
  it('stay unknown after resolution unless a provider contract supplies them', () => {
    setRuntimeRegistry({})
    expect(resolveProviderModelInfo({ modelId: 'custom-model' }, 'custom-provider').capabilities).toBeUndefined()
    expect(
      resolveProviderModelInfo({ modelId: 'custom-model', capabilities: [] }, 'custom-provider').capabilities
    ).toEqual([])
    expect(resolveProviderModelInfo({ modelId: 'gateway-model' }, 'chatbox-ai').capabilities).toEqual(['tool_use'])
  })
  it('is idempotent so resolved models can be saved and resolved again', () => {
    setRuntimeRegistry({})
    const cases: [ProviderModelInfo, string][] = [
      [{ modelId: 'gateway-model' }, 'chatbox-ai'],
      [{ modelId: 'deepseek-reasoner', capabilities: ['tool_use'] }, 'deepseek'],
      [{ modelId: 'local', capabilities: ['vision', 'reasoning'] }, 'local'],
    ]
    for (const [model, providerId] of cases) {
      const once = resolveProviderModelInfo(model, providerId)
      expect(resolveProviderModelInfo(once, providerId)).toEqual(once)
    }
  })
})
