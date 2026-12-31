import { newConfigs, settings } from '@shared/defaults'
import type { ModelInterface } from '@shared/models/types'
import type { ModelDependencies } from '@shared/types/adapters'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { testModelCapabilities } from './model-tester'

const chat = vi.hoisted(() => vi.fn<ModelInterface['chat']>())
vi.mock('@shared/providers', () => ({ getModel: () => ({ chat }) }))

async function testTools() {
  const result = await testModelCapabilities({
    providerId: 'local',
    modelId: 'example',
    settings: settings(),
    configs: newConfigs(),
    dependencies: {} as ModelDependencies,
  })
  return result.toolTest
}

describe('model tool use test', () => {
  const weather = {
    type: 'tool-call',
    toolName: 'get_weather',
    toolCallId: 'weather-1',
    args: { location: 'San Francisco' },
  } as const

  beforeEach(() => {
    // The text and vision requests both succeed before the tool probe runs.
    chat.mockReset().mockResolvedValueOnce({ contentParts: [] }).mockResolvedValueOnce({ contentParts: [] })
  })

  it('does not confirm tool use from a text-only reply', async () => {
    chat.mockResolvedValueOnce({ contentParts: [{ type: 'text', text: 'Sunny.' }] })
    expect(await testTools()).toEqual({ status: 'not-called' })
  })

  it('ignores a call to a different tool', async () => {
    chat.mockResolvedValueOnce({ contentParts: [{ ...weather, state: 'call', toolName: 'other' }] })
    expect(await testTools()).toEqual({ status: 'not-called' })
  })

  it.each(['call', 'result'] as const)('recognizes a weather tool %s alongside text', async (state) => {
    chat.mockResolvedValueOnce({
      contentParts: [
        { type: 'text', text: 'Checking' },
        { ...weather, state },
      ],
    })
    expect(await testTools()).toEqual({ status: 'success' })
  })

  it.each([null, {}, { location: 23 }, { location: 'SF', extra: true }])(
    'rejects invalid weather arguments even when the tool returned a result: %j',
    async (args) => {
      chat.mockResolvedValueOnce({ contentParts: [{ ...weather, state: 'result', args }] })
      expect((await testTools())?.status).toBe('error')
    }
  )

  it('does not confirm a tool call reported as an error', async () => {
    chat.mockResolvedValueOnce({ contentParts: [{ ...weather, state: 'error' }] })
    expect((await testTools())?.status).toBe('error')
  })

  it.each(['Request timed out', { message: 'Request timed out', code: 503 }])(
    'keeps the error details returned by the tool: %j',
    async (error) => {
      chat.mockResolvedValueOnce({ contentParts: [{ ...weather, state: 'error', result: { error } }] })
      expect(await testTools()).toEqual({ status: 'error', error: 'Request timed out' })
    }
  )

  it('preserves the provider error when the tool request fails', async () => {
    chat.mockRejectedValueOnce({ responseBody: '429 Too Many Requests', message: 'Bad response' })
    expect(await testTools()).toEqual({ status: 'error', error: '429 Too Many Requests' })
  })
})
