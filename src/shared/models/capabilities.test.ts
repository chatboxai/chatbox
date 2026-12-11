import { describe, expect, it } from 'vitest'
import '../providers/builtin-registration'
import { ModelProviderEnum, type ProviderModelInfo } from '../types'
import { resolveModelCapabilities, supportsModelToolUse, supportsModelVision } from './capabilities'
import { normalizeModelCapabilities } from './capability-vocabulary'

describe('model capabilities and scoped policy', () => {
  it('uses metadata for renamed Ollama models and does not infer vision from qwen3', () => {
    expect(
      resolveModelCapabilities(
        { modelId: 'my-local-model', capabilities: ['tool_use', 'reasoning'] },
        ModelProviderEnum.Ollama
      )
    ).toEqual(['tool_use', 'reasoning'])
    expect(resolveModelCapabilities({ modelId: 'qwen3:0.6b' }, ModelProviderEnum.Ollama)).toEqual([])
    expect(supportsModelToolUse({ modelId: 'qwen3:0.6b', capabilities: [] }, 'agent', ModelProviderEnum.Ollama)).toBe(
      false
    )
  })
  it('retains Chatbox default tool support only when metadata is unknown', () => {
    expect(supportsModelToolUse({ modelId: 'gateway-model' }, 'agent', ModelProviderEnum.ChatboxAI)).toBe(true)
    expect(
      supportsModelToolUse({ modelId: 'gateway-model', capabilities: [] }, 'agent', ModelProviderEnum.ChatboxAI)
    ).toBe(false)
  })
  it('separates declared tools from restricted scopes consistently across providers', () => {
    const model: ProviderModelInfo = { modelId: 'deepseek-r1', capabilities: ['tool_use', 'reasoning'] }
    for (const providerId of [
      ModelProviderEnum.DeepSeek,
      ModelProviderEnum.Ollama,
      ModelProviderEnum.ChatboxAI,
      'custom',
    ]) {
      expect(resolveModelCapabilities(model, providerId)).toContain('tool_use')
      expect(supportsModelToolUse(model, undefined, providerId)).toBe(true)
      for (const scope of ['agent', 'read-file', 'web-browsing'] as const)
        expect(supportsModelToolUse(model, scope, providerId)).toBe(false)
    }
    expect(supportsModelToolUse({ ...model, modelId: 'deepseek-v4-flash' }, 'agent')).toBe(true)
  })
  it('does not expose chat capabilities for embeddings', () => {
    expect(resolveModelCapabilities({ modelId: 'embed', type: 'embedding', capabilities: ['tool_use'] })).toEqual([])
    expect(resolveModelCapabilities({ modelId: 'image', type: 'image', capabilities: ['vision'] })).toEqual(['vision'])
  })
  it('requires a known vision capability for image input under every provider contract', () => {
    expect(supportsModelVision({ modelId: 'custom', capabilities: ['vision'] }, 'custom')).toBe(true)
    expect(supportsModelVision({ modelId: 'custom' }, 'custom')).toBe(false)
    expect(supportsModelVision({ modelId: 'gateway-model' }, ModelProviderEnum.ChatboxAI)).toBe(false)
  })
  it('applies rules from the provider definition only to that provider', () => {
    const model: ProviderModelInfo = { modelId: 'deepseek-reasoner', capabilities: ['tool_use', 'vision'] }
    expect(resolveModelCapabilities(model, ModelProviderEnum.DeepSeek)).toEqual(['tool_use', 'vision', 'reasoning'])
    expect(resolveModelCapabilities(model, ModelProviderEnum.SiliconFlow)).toEqual(['tool_use', 'vision'])
    expect(resolveModelCapabilities({ modelId: 'gateway-model' }, 'custom')).toEqual([])
    expect(resolveModelCapabilities({ modelId: 'image', type: 'image' }, ModelProviderEnum.ChatboxAI)).toEqual([])
    for (const providerId of [ModelProviderEnum.DeepSeek, ModelProviderEnum.ChatboxAI]) {
      const once = resolveModelCapabilities({ modelId: 'deepseek-chat' }, providerId)
      expect(resolveModelCapabilities({ modelId: 'deepseek-chat', capabilities: once }, providerId)).toEqual(once)
    }
  })
  it('normalizes reported capability lists to the shared vocabulary', () => {
    expect(normalizeModelCapabilities(['vision', 'web_search', 'audio', 1])).toEqual(['vision', 'web_search'])
    expect(normalizeModelCapabilities([])).toEqual([])
    expect(normalizeModelCapabilities(undefined)).toBeUndefined()
    expect(normalizeModelCapabilities('vision')).toBeUndefined()
  })
})
