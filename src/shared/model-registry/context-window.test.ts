import '../providers/builtin-registration'
import { describe, expect, it } from 'vitest'
import { FALLBACK_CONTEXT_WINDOW_TOKENS, findModelContextWindow, resolveContextWindow } from './context-window'
import type { ModelMetadata, ModelRegistryData } from './types'

function model(modelId: string, contextWindow: number): ModelMetadata {
  return { modelId, type: 'chat', capabilities: [], contextWindow, maxOutput: 8_192 }
}

const registry: ModelRegistryData = {
  openai: { 'gpt-4.1': model('gpt-4.1', 1_047_576) },
  openrouter: { 'gpt-4.1': model('gpt-4.1', 1_047_576), 'shared-model': model('shared-model', 64_000) },
  'vercel-ai-gateway': { 'shared-model': model('shared-model', 32_000) },
}

describe('findModelContextWindow', () => {
  it('prefers the configured window, then the provider section', () => {
    expect(findModelContextWindow({ providerId: 'openai', modelId: 'gpt-4.1', contextWindow: 50_000 }, registry)).toBe(
      50_000
    )
    expect(findModelContextWindow({ providerId: 'openrouter', modelId: 'shared-model' }, registry)).toBe(64_000)
  })

  it('accepts other sections for a models.dev provider only when the best matches agree', () => {
    expect(findModelContextWindow({ providerId: 'deepseek', modelId: 'gpt-4.1' }, registry)).toBe(1_047_576)
    expect(findModelContextWindow({ providerId: 'deepseek', modelId: 'shared-model' }, registry)).toBeUndefined()
  })

  it("does not borrow another provider's window for local or custom providers", () => {
    expect(findModelContextWindow({ providerId: 'ollama', modelId: 'gpt-4.1' }, registry)).toBeUndefined()
    expect(findModelContextWindow({ providerId: 'lm-studio', modelId: 'gpt-4.1' }, registry)).toBeUndefined()
    expect(findModelContextWindow({ providerId: 'custom-provider-1', modelId: 'gpt-4.1' }, registry)).toBeUndefined()
    expect(findModelContextWindow({ modelId: 'gpt-4.1' }, registry)).toBeUndefined()
  })
})

describe('resolveContextWindow', () => {
  it('falls back to the shared default when no window is known', () => {
    expect(resolveContextWindow({ providerId: 'ollama', modelId: 'llama3' }, registry)).toBe(
      FALLBACK_CONTEXT_WINDOW_TOKENS
    )
    expect(resolveContextWindow({ providerId: 'openai', modelId: 'gpt-4.1' }, registry)).toBe(1_047_576)
  })
})
