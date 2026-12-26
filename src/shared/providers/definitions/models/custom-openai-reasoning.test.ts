import type { LanguageModelV4CallOptions } from '@ai-sdk/provider'
import type { CallChatCompletionOptions } from '@shared/models/types'
import type { ProviderModelInfo } from '@shared/types'
import type { ModelDependencies } from '@shared/types/adapters'
import {
  getReasoningControlLevel,
  getReasoningControlOptions,
  getReasoningProviderOptions,
} from '@shared/utils/reasoning-control'
import { describe, expect, it, vi } from 'vitest'
import CustomOpenAI from './custom-openai'

class RecordingCustomOpenAI extends CustomOpenAI {
  send(options: CallChatCompletionOptions) {
    const settings = this.getCallSettings(options)
    return this.getChatModel(options).doGenerate({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }],
      ...settings,
    } as LanguageModelV4CallOptions)
  }
}

function recordingModel(modelId: string) {
  const requests: Record<string, unknown>[] = []
  const model: ProviderModelInfo = { modelId, providerId: 'custom-test', apiStyle: 'openai', type: 'chat' }
  const dependencies: ModelDependencies = {
    request: {
      apiRequest: vi.fn((request) => {
        requests.push(JSON.parse(String(request.body)))
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: 'test',
              object: 'chat.completion',
              created: 1,
              model: modelId,
              choices: [{ index: 0, message: { role: 'assistant', content: 'Hello' }, finish_reason: 'stop' }],
              usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
            }),
            { headers: { 'content-type': 'application/json' } }
          )
        )
      }),
      fetchWithOptions: vi.fn(),
    },
    storage: { saveImage: vi.fn(), getImage: vi.fn() },
    sentry: { captureException: vi.fn(), withScope: vi.fn() },
    getRemoteConfig: vi.fn(),
    platformType: 'desktop',
  }
  return {
    model,
    instance: new RecordingCustomOpenAI(
      { apiKey: 'test-key', apiHost: 'https://example.com/v1', apiPath: '/chat/completions', model },
      dependencies
    ),
    requests,
  }
}

describe('custom OpenAI DeepSeek reasoning requests', () => {
  it.each(['deepseek-v3.2', 'deepseek-v4-pro'])('sends the selected off control for %s', async (modelId) => {
    const { model, instance, requests } = recordingModel(modelId)
    await instance.send({ providerOptions: getReasoningProviderOptions('custom-test', model, 'off') })
    expect(requests[0].thinking).toEqual({ type: 'disabled' })
    expect(requests[0]).not.toHaveProperty('reasoning_effort')
  })
  it('sends V4 thinking and the supported effort', async () => {
    const { model, instance, requests } = recordingModel('deepseek-v4-pro')
    await instance.send({ providerOptions: getReasoningProviderOptions('custom-test', model, 'high') })
    expect(requests[0]).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: 'max' })
  })
  it('leaves the upstream default unchanged', async () => {
    const { model, instance, requests } = recordingModel('deepseek-v3.2')
    await instance.send({ providerOptions: getReasoningProviderOptions('custom-test', model, 'default') })
    expect(requests[0]).not.toHaveProperty('thinking')
    expect(requests[0]).not.toHaveProperty('reasoning_effort')
  })
  it('does not send DeepSeek controls to GPT', async () => {
    const { instance, requests } = recordingModel('gpt-5.1')
    await instance.send({
      providerOptions: {
        deepseek: { thinking: { type: 'disabled' }, reasoningEffort: 'max' },
        openai: { reasoningEffort: 'high' },
      },
    })
    expect(requests[0]).not.toHaveProperty('thinking')
    expect(requests[0].reasoning_effort).toBe('high')
  })
})

describe('custom OpenAI Gemini reasoning requests', () => {
  it.each([
    ['gemini-2.5-flash', 'off', 'none'],
    ['gemini-2.5-pro', 'low', 'low'],
    ['gemini-3.1-pro', 'medium', 'medium'],
    ['gemini-4-argon', 'high', 'high'],
  ] as const)('sends %s %s as reasoning_effort %s', async (modelId, level, effort) => {
    const { model, instance, requests } = recordingModel(modelId)
    await instance.send({ providerOptions: getReasoningProviderOptions('custom-test', model, level) })
    expect(requests[0].reasoning_effort).toBe(effort)
    for (const key of ['google', 'thinkingConfig', 'forceReasoning', 'reasoningSummary', 'include']) {
      expect(requests[0]).not.toHaveProperty(key)
    }
  })
})

describe('custom OpenAI model-specific effort controls', () => {
  it.each([
    ['Qwen4-Max', ['off', 'low', 'high', 'xhigh']],
    ['vendor/glm-5.4', ['low', 'high', 'max']],
    ['GLM-5.3-FlashX', ['low', 'high', 'max']],
    ['Kimi-K3.1-Pro-HighSpeed', ['low', 'high', 'max']],
    ['MiniMax-M4', ['low', 'medium', 'high', 'xhigh', 'max']],
  ] as const)('round trips %s menu choices through the SDK', async (id, expected) => {
    const { model, instance, requests } = recordingModel(id)
    const levels = getReasoningControlOptions('custom-test', model).map((option) => option.level)
    expect(levels).toEqual(['default', ...expected])
    for (const level of levels) {
      const providerOptions = getReasoningProviderOptions('custom-test', model, level)
      expect(getReasoningControlLevel('custom-test', model, providerOptions)).toBe(level)
      await instance.send({ providerOptions })
      const body = requests.at(-1)
      if (level === 'off' || level === 'default') expect(body).not.toHaveProperty('reasoning_effort')
      else expect(body?.reasoning_effort).toBe(level)
      if (level === 'off') expect(body?.enable_thinking).toBe(false)
      else expect(body).not.toHaveProperty('enable_thinking')
      expect(getReasoningProviderOptions('custom-test', model, 'default', providerOptions)).toBeUndefined()
    }
  })

  it('honors narrower gateway declarations and rejects stale effort values', async () => {
    const { model, instance, requests } = recordingModel('MiniMax-M4')
    model.reasoningParameters = ['reasoning_effort']
    model.reasoningEfforts = ['high', 'unknown']
    expect(getReasoningControlOptions('custom-test', model).map((item) => item.level)).toEqual(['default', 'high'])
    await instance.send({ providerOptions: { openaiCompatible: { reasoningEffort: 'max' } } })
    expect(requests[0]).not.toHaveProperty('reasoning_effort')
    model.reasoningParameters = []
    expect(getReasoningControlOptions('custom-test', model)).toEqual([])
  })

  it('requires explicit effort metadata for unknown models and respects API style', () => {
    const { model } = recordingModel('GLM-5.3-EV')
    expect(getReasoningControlOptions('custom-test', model)).toEqual([])
    model.reasoningParameters = ['reasoning_effort']
    model.reasoningEfforts = ['low', 'max']
    expect(getReasoningControlOptions('custom-test', model).map((item) => item.level)).toEqual([
      'default',
      'low',
      'max',
    ])
    model.apiStyle = 'anthropic'
    expect(getReasoningControlOptions('custom-test', model)).toEqual([])
  })
})
