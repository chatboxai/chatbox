import { describe, expect, it } from 'vitest'
import type { MessageUsage } from '../types'
import { estimateMessageCost, formatCostUsd, isLocalProvider } from './message-cost'

const usage: MessageUsage = {
  inputTokens: 1_000_000,
  outputTokens: 1_000_000,
  totalTokens: 2_000_000,
}

describe('estimateMessageCost', () => {
  it('estimates from models.dev registry prices (gpt-4o-mini: $0.15 in / $0.60 out per 1M)', () => {
    // 'openai' is filtered out of the UI, but the registry still carries its prices.
    const cost = estimateMessageCost('openai', 'gpt-4o-mini', usage)
    expect(cost).toBeCloseTo(0.75, 9)
  })

  it('falls back to the OpenRouter registry bucket for unknown host providers', () => {
    const cost = estimateMessageCost('custom-provider', 'tngtech/deepseek-r1t2-chimera', usage)
    expect(cost).toBeCloseTo(3.625, 9)
  })

  it('returns undefined for local providers', () => {
    expect(estimateMessageCost('ollama', 'llama3', usage)).toBeUndefined()
    expect(estimateMessageCost('lm-studio', 'llama3', usage)).toBeUndefined()
  })

  it('returns undefined without model or usage', () => {
    expect(estimateMessageCost('openai', undefined, usage)).toBeUndefined()
    expect(estimateMessageCost('openai', 'gpt-4o-mini', undefined)).toBeUndefined()
    // Unknown provider + model only in the OpenAI bucket → no pricing found.
    expect(estimateMessageCost(undefined, 'gpt-4o-mini', usage)).toBeUndefined()
  })

  it('keeps cached input tokens inside the input rate (conservative estimate)', () => {
    const cachedUsage: MessageUsage = { ...usage, cachedInputTokens: 500_000 }
    const cost = estimateMessageCost('openai', 'gpt-4o-mini', cachedUsage)
    // All 1M input tokens (cached or not) billed at the full input rate.
    expect(cost).toBeCloseTo(0.75, 9)
  })
})

describe('isLocalProvider', () => {
  it('treats Ollama and LM Studio as free local runtimes', () => {
    expect(isLocalProvider('ollama')).toBe(true)
    expect(isLocalProvider('lm-studio')).toBe(true)
    expect(isLocalProvider('openrouter')).toBe(false)
    expect(isLocalProvider(undefined)).toBe(false)
  })
})

describe('formatCostUsd', () => {
  it('uses four decimals below one dollar and two above', () => {
    expect(formatCostUsd(0.00123456)).toBe('$0.0012')
    expect(formatCostUsd(0.75)).toBe('$0.7500')
    expect(formatCostUsd(1.23456)).toBe('$1.23')
  })
})
