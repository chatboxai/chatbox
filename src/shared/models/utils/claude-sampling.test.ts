import { describe, expect, it } from 'vitest'
import { isClaudeFixedSamplingModel } from './claude-sampling'

describe('isClaudeFixedSamplingModel', () => {
  it.each([
    'claude-opus-5',
    'claude-opus-5-5',
    'claude-sonnet-5',
    'claude-sonnet-5-5',
    'claude-haiku-5-5',
    'claude-fable-5-2',
    'claude-opus-4-7',
    'claude-opus-4-8',
    'us.anthropic.claude-opus-5',
    'us.anthropic.claude-sonnet-5',
    'global.anthropic.claude-sonnet-5-5',
    'anthropic.claude-opus-4-8-v1:0',
    'anthropic/claude-sonnet-5.5',
    'anthropic/claude-opus-4.7',
    'claude-mythos-preview',
    'anthropic.claude-mythos-preview',
    'claude-opus-4-7[1m]',
    'anthropic:claude-opus-5',
  ])('pins sampling for %s', (modelId) => {
    expect(isClaudeFixedSamplingModel(modelId)).toBe(true)
  })

  it.each([
    'claude-sonnet-4-6',
    'claude-opus-4-6',
    'claude-haiku-4-5',
    'claude-sonnet-4-5-20250929',
    'claude-opus-4-1-20250805',
    'claude-sonnet-4-20250514',
    'claude-3-5-sonnet-20241022',
    'claude-3-7-sonnet-latest',
    'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
    'anthropic/claude-sonnet-4.5',
    'claude-sonnet-20250514',
    'claude-2.1',
    'gpt-5',
    'us.amazon.nova-pro-v1:0',
  ])('leaves sampling free for %s', (modelId) => {
    expect(isClaudeFixedSamplingModel(modelId)).toBe(false)
  })

  it.each(['ollama', 'lm-studio'])('leaves sampling free for the %s local provider', (providerId) => {
    expect(isClaudeFixedSamplingModel('claude-sonnet-5', providerId)).toBe(false)
  })
})
