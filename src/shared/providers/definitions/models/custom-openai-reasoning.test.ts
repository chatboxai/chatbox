import type { LanguageModelV4CallOptions } from '@ai-sdk/provider'
import type { CallChatCompletionOptions } from '@shared/models/types'
import type { ProviderModelInfo } from '@shared/types'
import type { ModelDependencies } from '@shared/types/adapters'
import { getReasoningProviderOptions } from '@shared/utils/reasoning-control'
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
