import { describe, expect, it } from 'vitest'
import TestPlatform from '../../../src/renderer/platform/test_platform'
import { supportsModelToolUse } from '../../../src/shared/models/capabilities'
import Ollama from '../../../src/shared/providers/definitions/models/ollama'
import { resolveProviderModelInfo } from '../../../src/shared/providers/model-config'
import { ModelProviderEnum } from '../../../src/shared/types'
import { createMockModelDependencies } from '../mocks/model-dependencies'
import { MockSentryAdapter } from '../mocks/sentry'

describe.skipIf(process.env.RUN_OLLAMA_LIVE_TESTS !== '1')('local Ollama metadata and generation', () => {
  it('uses native metadata consistently in the selector and real model request', async () => {
    const dependencies = await createMockModelDependencies(new TestPlatform(), new MockSentryAdapter())
    const modelId = 'qwen3:0.6b'
    const provider = new Ollama({ ollamaHost: 'http://127.0.0.1:11434', model: { modelId } }, dependencies)
    const models = await provider.listModels()
    const discovered = models.find((model) => model.modelId === modelId)
    expect(discovered).toBeDefined()
    if (!discovered) throw new Error(`${modelId} must be installed locally`)
    const resolved = resolveProviderModelInfo(discovered, ModelProviderEnum.Ollama)
    expect(resolved.capabilities).toContain('tool_use')
    expect(resolved.capabilities).toContain('reasoning')
    expect(resolved.capabilities).not.toContain('vision')
    expect(resolved.contextWindow).toBeGreaterThan(0)
    const model = new Ollama(
      { ollamaHost: 'http://127.0.0.1:11434', model: resolved, maxOutputTokens: 512 },
      dependencies
    )
    expect(model.isSupportToolUse('agent')).toBe(supportsModelToolUse(resolved, 'agent', ModelProviderEnum.Ollama))
    expect(model.isSupportVision()).toBe(false)
    expect(model.isSupportReasoning()).toBe(true)
    const result = await model.chat([{ role: 'user', content: 'Reply with exactly OLLAMA_OK. /no_think' }], {})
    const text = result.contentParts
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('')
    expect(text).toContain('OLLAMA_OK')
  }, 90_000)

  it('loads the model with the context window Chatbox resolves for it', async () => {
    const dependencies = await createMockModelDependencies(new TestPlatform(), new MockSentryAdapter())
    const contextWindow = 16_384
    const model = new Ollama(
      {
        ollamaHost: 'http://127.0.0.1:11434',
        model: { modelId: 'qwen3:0.6b', contextWindow },
        maxOutputTokens: 16,
      },
      dependencies
    )
    await model.chat([{ role: 'user', content: 'Reply with exactly OLLAMA_OK. /no_think' }], {})
    await expect(model.getRuntimeContextWindow(AbortSignal.timeout(10_000))).resolves.toBe(contextWindow)
  }, 180_000)
})
