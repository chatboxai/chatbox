import { ModelProviderEnum } from '../../types/provider'

/**
 * Claude Opus 4.7 / 4.8 and every Claude 5-and-later family (Opus, Sonnet, Haiku, Fable,
 * Mythos) accept only the default sampling parameters: a temperature other than 1, a top_p
 * other than 0.99, or any top_k returns a 400, on the Claude API and on Amazon Bedrock alike.
 * https://platform.claude.com/docs/en/build-with-claude/thinking/reference/configuration#sampling-parameters
 *
 * @ai-sdk/anthropic already drops them on the direct Claude route; Bedrock (@ai-sdk/amazon-bedrock
 * before 5.0.93) and OpenAI-compatible routes to Claude send them as given, so callers omit them.
 *
 * Matches native ids (`claude-opus-5`, `claude-opus-4-7[1m]`, `claude-mythos-preview`), Bedrock ids
 * (`us.anthropic.claude-sonnet-5`, `anthropic.claude-opus-4-8-v1:0`) and aggregator ids
 * (`anthropic/claude-sonnet-5.5`). Dated 4.x ids such as `claude-sonnet-20250514` stay free.
 */
const CLAUDE_FIXED_SAMPLING_MODEL_PATTERN =
  /(?:^|[./:-])claude-(?:mythos(?:[-.:@[]|$)|(?:opus-4[.-][78]|[a-z]+-(?:[5-9]|[1-9]\d))(?:[-.:@[]|$))/i

// Local inference servers own their sampling contract, whatever a model is called there.
const LOCAL_PROVIDER_IDS = new Set<string>([ModelProviderEnum.LMStudio, ModelProviderEnum.Ollama])

export function isClaudeFixedSamplingModel(modelId: string, providerId?: string): boolean {
  return !LOCAL_PROVIDER_IDS.has(providerId ?? '') && CLAUDE_FIXED_SAMPLING_MODEL_PATTERN.test(modelId)
}
