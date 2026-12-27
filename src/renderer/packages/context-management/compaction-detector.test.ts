import { DEFAULT_COMPACTION_THRESHOLD, OUTPUT_RESERVE_TOKENS } from '@chatbox/core/application/token-estimation/math'
import { FALLBACK_CONTEXT_WINDOW_TOKENS } from '@shared/model-registry/context-window'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveCompactionBudget } from './compaction-detector'

/** Usable window when the reply limit is unknown: the reservation is capped at a quarter of the window. */
function usableWindow(contextWindow: number): number {
  return contextWindow - Math.min(OUTPUT_RESERVE_TOKENS, Math.floor(contextWindow * 0.25))
}

vi.mock('../model-registry', () => ({
  resolveModelContextWindowSync: vi.fn((query: { modelId: string; contextWindow?: number }) => {
    const contextWindows: Record<string, number> = {
      'gpt-4o': 128_000,
      'gpt-4o-mini': 128_000,
      'claude-3-5-sonnet-20241022': 200_000,
      'claude-3-haiku-20240307': 200_000,
      'gemini-1.5-pro': 1_000_000,
      'deepseek-chat': 64_000,
      'small-model': 40_000,
    }
    return query.contextWindow ?? contextWindows[query.modelId] ?? 128_000
  }),
}))

describe('compaction-detector', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('resolveCompactionBudget', () => {
    it('returns threshold tokens for known model', () => {
      const contextWindow = 128_000
      const availableWindow = usableWindow(contextWindow)
      const expectedThreshold = Math.floor(availableWindow * DEFAULT_COMPACTION_THRESHOLD)

      const result = resolveCompactionBudget('openai', 'gpt-4o')?.thresholdTokens
      expect(result).toBe(expectedThreshold)
    })

    it('returns the fallback-window threshold for unknown model', () => {
      const availableWindow = usableWindow(FALLBACK_CONTEXT_WINDOW_TOKENS)
      const result = resolveCompactionBudget('openai', 'unknown-model')?.thresholdTokens
      expect(result).toBe(Math.floor(availableWindow * DEFAULT_COMPACTION_THRESHOLD))
    })

    it('uses custom threshold from settings', () => {
      const contextWindow = 128_000
      const availableWindow = usableWindow(contextWindow)
      const customThreshold = 0.5
      const expectedThreshold = Math.floor(availableWindow * customThreshold)

      const result = resolveCompactionBudget('openai', 'gpt-4o', {
        compactionThreshold: customThreshold,
      })?.thresholdTokens
      expect(result).toBe(expectedThreshold)
    })

    it('reserves the reply limit instead of a fixed share of a small window', () => {
      expect(resolveCompactionBudget('ollama', 'local-9b', undefined, 16_384, 2_048)?.thresholdTokens).toBe(
        Math.floor((16_384 - 2_048) * DEFAULT_COMPACTION_THRESHOLD)
      )
      expect(resolveCompactionBudget('ollama', 'local-9b', undefined, 16_384)?.thresholdTokens).toBe(
        Math.floor((16_384 - 4_096) * DEFAULT_COMPACTION_THRESHOLD)
      )
    })

    it('handles model with small context window', () => {
      const contextWindow = 40_000
      const availableWindow = usableWindow(contextWindow)

      const result = resolveCompactionBudget('openai', 'small-model')?.thresholdTokens

      expect(result).toBe(Math.floor(availableWindow * DEFAULT_COMPACTION_THRESHOLD))
    })

    it('uses provided contextWindow when specified', () => {
      const providedContextWindow = 64_000
      const availableWindow = usableWindow(providedContextWindow)
      const expectedThreshold = Math.floor(availableWindow * DEFAULT_COMPACTION_THRESHOLD)

      const result = resolveCompactionBudget('openai', 'gpt-4o', undefined, providedContextWindow)?.thresholdTokens
      expect(result).toBe(expectedThreshold)
    })

    it('returns threshold for unknown model when contextWindow is provided', () => {
      const providedContextWindow = 50_000
      const availableWindow = usableWindow(providedContextWindow)
      const expectedThreshold = Math.floor(availableWindow * DEFAULT_COMPACTION_THRESHOLD)

      const result = resolveCompactionBudget(
        'openai',
        'unknown-model',
        undefined,
        providedContextWindow
      )?.thresholdTokens
      expect(result).toBe(expectedThreshold)
    })
  })
})
