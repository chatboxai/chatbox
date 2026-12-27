import type { ModelInterface } from '@shared/models/types'
import { summarizeConversation } from '@shared/prompts'
import type { ModelImageResolver } from '@shared/services/model-message-converter'
import { estimateImageTokens } from '@shared/token-estimation/attachments'
import { getMessageText } from '@shared/utils/message'
import { getReasoningProviderOptions } from '@shared/utils/reasoning-control'
import { prepareModelMessages } from '../../generation/model-message-preparation'
import type { Message, ProviderOptions, SessionSettings } from '../../types'
import { ModelProviderEnum } from '../../types/provider'
import { COMPACTION_SUMMARY_ALLOWANCE_MAX_TOKENS, estimateTokensBySampling } from '../token-estimation/math'

/**
 * Parameters that turn reasoning off for a summary request: the ones the input box sends
 * for its "off" level. Ollama maps `reasoning_effort: none` to `think: false`; gpt-oss
 * cannot turn thinking off.
 */
function getSummaryReasoningOffOptions(
  provider: string | undefined,
  model: Pick<ModelInterface, 'modelId' | 'apiStyle'>
): ProviderOptions | undefined {
  if (provider === ModelProviderEnum.Ollama) {
    return /(?:^|\/)gpt-oss/i.test(model.modelId) ? undefined : { openaiCompatible: { reasoningEffort: 'none' } }
  }
  return getReasoningProviderOptions(provider, { modelId: model.modelId, apiStyle: model.apiStyle }, 'off')
}

/**
 * Creates the summary model. When the request turns reasoning off, the reply is only the
 * summary, so it is capped at the summary allowance the compaction planned for and the cap
 * is returned for the prompt's length target; otherwise thinking would count toward the cap
 * and the model keeps the caller's limit.
 */
export async function createSummaryModel<T extends SessionSettings>(
  settings: T,
  createModel: (settings: T) => Promise<ModelInterface>,
  allowanceTokens = COMPACTION_SUMMARY_ALLOWANCE_MAX_TOKENS
): Promise<{ model: ModelInterface; providerOptions?: ProviderOptions; maxOutputTokens?: number }> {
  const model = await createModel(settings)
  const providerOptions = getSummaryReasoningOffOptions(settings.provider, model)
  if (!providerOptions) return { model }
  const maxTokens = Math.min(settings.maxTokens ?? allowanceTokens, allowanceTokens)
  return { model: await createModel({ ...settings, maxTokens }), providerOptions, maxOutputTokens: maxTokens }
}

/** The estimate a summary request is sized by; tool calls are expected to be flattened to text already. */
export function estimateSummaryInputTokens(message: Message): number {
  return estimateTokensBySampling(getMessageText(message, false), 'default') + estimateImageTokens(message)
}

/**
 * Whether a summary request roughly fits a model's known context window: the conversation, the
 * instruction and the reply allowance. An unknown window counts as fitting.
 */
export function summaryRequestFits(options: {
  messages: Message[]
  languageName: string
  prompt?: string
  contextWindow: number | undefined
  allowanceTokens?: number
}): boolean {
  if (!options.contextWindow) return true
  let tokens = options.allowanceTokens ?? COMPACTION_SUMMARY_ALLOWANCE_MAX_TOKENS
  for (const message of summarizeConversation(options.messages, options.languageName, options.prompt)) {
    tokens += estimateSummaryInputTokens(message)
  }
  return tokens <= options.contextWindow
}

export async function generateCompactionSummaryWithModel(options: {
  model: ModelInterface
  providerOptions?: ProviderOptions
  maxOutputTokens?: number
  messages: Message[]
  languageName: string
  prompt?: string
  resolveImage?: ModelImageResolver
  onStreamUpdate?: (text: string) => void
  abortSignal?: AbortSignal
}): Promise<{ success: boolean; summary?: string; error?: Error }> {
  if (options.messages.length === 0) return { success: true, summary: '' }

  try {
    const { coreMessages } = await prepareModelMessages({
      messages: summarizeConversation(options.messages, options.languageName, options.prompt, options.maxOutputTokens),
      model: options.model,
      resolveImage: options.resolveImage ?? (async () => null),
    })
    const result = await options.model.chat(coreMessages, {
      signal: options.abortSignal,
      providerOptions: options.providerOptions,
      onResultChange(data) {
        if (!data.contentParts || !options.onStreamUpdate) return
        options.onStreamUpdate(
          data.contentParts
            .filter((part) => part.type === 'text')
            .map((part) => part.text)
            .join('')
        )
      },
    })
    const summary =
      result.contentParts
        ?.filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('')
        .replace(/<think>.*?<\/think>/gs, '')
        .trim() ?? ''
    return { success: true, summary }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error : new Error(String(error)) }
  }
}
