/**
 * Visible transcript long enough that a provider prompt-cache prefix is
 * worth protecting. ~1k tokens at the usual 4-chars-per-token heuristic,
 * which is also the floor most hosts use before they cache a prefix.
 */
export const PROMPT_CACHE_CONFIRM_MIN_CHARS = 4000

export type PromptCacheDeleteTarget = 'message' | 'summary'
