import { afterEach, describe, expect, it } from 'vitest'
import { setRuntimeRegistry } from '../model-registry/enrich'
import './builtin-registration'
import type { ProviderModelInfo } from '../types'
import {
  applyModelEdit,
  applyReportedModelFacts,
  mergeProviderModelCapabilities,
  mergeReportedModels,
  NEW_MODEL_EDIT_VALUES,
  resolveProviderModelInfo,
  withConfirmedCapabilities,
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

describe('user overrides', () => {
  afterEach(() => setRuntimeRegistry(null))
  const catalog = {
    'test-provider': {
      'test-model': {
        modelId: 'test-model',
        type: 'chat' as const,
        capabilities: [],
        contextWindow: 32000,
        maxOutput: 0,
      },
    },
  }

  it('take precedence over catalog facts and saved facts', () => {
    setRuntimeRegistry(catalog)
    const result = resolveProviderModelInfo(
      {
        modelId: 'test-model',
        capabilities: ['reasoning'],
        contextWindow: 4096,
        overrides: { capabilities: ['vision'], contextWindow: 64000 },
      },
      'test-provider'
    )
    expect(result).toMatchObject({ capabilities: ['vision'], contextWindow: 64000 })
    expect(resolveProviderModelInfo(result, 'test-provider')).toEqual(result)
  })

  it('keep an explicitly empty capability list', () => {
    setRuntimeRegistry({})
    expect(
      resolveProviderModelInfo({ modelId: 'gateway-model', overrides: { capabilities: [] } }, 'chatbox-ai').capabilities
    ).toEqual([])
  })

  it('stay subject to provider contracts', () => {
    setRuntimeRegistry({})
    expect(
      resolveProviderModelInfo({ modelId: 'local', overrides: { capabilities: ['vision', 'tool_use'] } }, 'local')
        .capabilities
    ).toEqual(
      resolveProviderModelInfo({ modelId: 'local', capabilities: ['vision', 'tool_use'] }, 'local').capabilities
    )
    expect(
      resolveProviderModelInfo({ modelId: 'deepseek-reasoner', overrides: { capabilities: [] } }, 'deepseek')
        .capabilities
    ).toContain('reasoning')
  })

  it('survive a model list refresh', () => {
    const saved: ProviderModelInfo = {
      modelId: 'model',
      capabilities: ['tool_use'],
      overrides: { capabilities: ['vision'], maxOutput: 1000 },
    }
    expect(mergeReportedModels([saved], [{ modelId: 'model', capabilities: [], contextWindow: 8192 }])).toEqual([
      { ...saved, capabilities: [], contextWindow: 8192 },
    ])
  })
})

describe('applyModelEdit', () => {
  test('persists an explicit image editing choice alongside the selected API style', () => {
    const saved: ProviderModelInfo = { modelId: 'image', type: 'image', apiStyle: 'google' }
    expect(
      applyModelEdit(saved, saved, {
        ...saved,
        apiStyle: 'openai',
        imageGeneration: true,
        imageEditing: false,
      })
    ).toEqual({
      ...saved,
      apiStyle: 'openai',
      imageGeneration: true,
      imageEditing: false,
    })
  })

  const saved: ProviderModelInfo = { modelId: 'model', type: 'chat', capabilities: ['tool_use'], contextWindow: 8192 }
  const shown = { modelId: 'model', type: 'chat' as const, capabilities: ['tool_use' as const], contextWindow: 32000 }

  it('sets and clears the API format only when the editor offers one', () => {
    const claude = applyModelEdit(saved, shown, { ...shown, apiStyle: 'anthropic' })
    expect(claude.apiStyle).toBe('anthropic')
    expect(
      applyModelEdit(claude, { ...shown, apiStyle: 'anthropic' }, { ...shown, apiStyle: undefined })
    ).not.toHaveProperty('apiStyle')
    expect(applyModelEdit(claude, { ...shown, apiStyle: 'anthropic' }, shown).apiStyle).toBe('anthropic')
  })

  it('saves nothing new when nothing changed', () => {
    expect(applyModelEdit(saved, shown, { ...shown, capabilities: ['tool_use'] })).toEqual(saved)
  })

  it('records only the changed fields as overrides', () => {
    expect(applyModelEdit(saved, shown, { ...shown, capabilities: ['tool_use', 'vision'], maxOutput: 4096 })).toEqual({
      ...saved,
      overrides: { capabilities: ['tool_use', 'vision'], maxOutput: 4096 },
    })
  })

  it('removes a cleared limit override and keeps the others', () => {
    const withOverrides: ProviderModelInfo = { ...saved, overrides: { contextWindow: 64000, maxOutput: 4096 } }
    expect(
      applyModelEdit(withOverrides, { ...shown, contextWindow: 64000 }, { ...shown, contextWindow: undefined })
    ).toEqual({ ...saved, overrides: { maxOutput: 4096 } })
  })

  it('writes nickname and type only when they changed', () => {
    expect(applyModelEdit({ modelId: 'model' }, { modelId: 'model' }, { modelId: 'model', type: 'chat' })).toEqual({
      modelId: 'model',
    })
    expect(
      applyModelEdit(
        { modelId: 'model' },
        { modelId: 'model' },
        { modelId: 'model', nickname: ' Mine ', type: 'embedding' }
      )
    ).toEqual({ modelId: 'model', nickname: 'Mine', type: 'embedding' })
  })

  it('records the capabilities of a new model as user-set', () => {
    expect(
      applyModelEdit(undefined, NEW_MODEL_EDIT_VALUES, { modelId: 'new', type: 'chat', capabilities: ['vision'] })
    ).toEqual({ modelId: 'new', overrides: { capabilities: ['vision'] } })
  })
})

describe('withConfirmedCapabilities', () => {
  const saved: ProviderModelInfo = { modelId: 'model', capabilities: ['tool_use'] }

  it('returns the saved entry when the test confirmed nothing new', () => {
    expect(withConfirmedCapabilities(saved, ['tool_use'], ['tool_use'])).toBe(saved)
  })

  it('records confirmed capabilities on top of the resolved ones', () => {
    expect(withConfirmedCapabilities(saved, ['tool_use', 'reasoning'], ['vision'])).toEqual({
      ...saved,
      overrides: { capabilities: ['tool_use', 'reasoning', 'vision'] },
    })
  })
})
