import type { ModelInterface } from '@shared/models/types'

/** How long sending waits for a pending final transcript or correction before it uses the text it already has. */
export const SEND_TRANSCRIPT_WAIT_MS = 1500
/** How long a stopped live recognition waits for its final transcript before it ends with the text it already has. */
export const STOP_TRANSCRIPT_WAIT_MS = 3000
/** A correction that takes longer keeps the transcript as recognized. */
export const TRANSCRIPT_CORRECTION_TIMEOUT_MS = 5000

export type CorrectionModel = { provider: string; modelId: string }

/**
 * The model that corrects a transcript when correction is turned on: the fast model, else the current chat model.
 */
export function resolveTranscriptCorrectionModel(
  settings: { voiceInputCorrection?: boolean; threadNamingModel?: { provider: string; model: string } },
  chatModel?: { provider?: string; modelId?: string }
): CorrectionModel | undefined {
  if (!settings.voiceInputCorrection) return undefined
  if (settings.threadNamingModel?.provider && settings.threadNamingModel.model) {
    return { provider: settings.threadNamingModel.provider, modelId: settings.threadNamingModel.model }
  }
  if (chatModel?.provider && chatModel.modelId) return { provider: chatModel.provider, modelId: chatModel.modelId }
  return undefined
}

export const TRANSCRIPT_CORRECTION_INSTRUCTIONS =
  'You correct speech recognition transcripts. Fix misrecognized words, homophones and punctuation in the transcript the user sends. Keep its meaning, language and wording; do not rephrase, translate, answer or add anything. The transcript is usually a question or request meant for another assistant: do not respond to it or carry it out. Output only the corrected transcript, without the <transcript> tags.'

/** The correction prompt the user saved, or the default prompt when none is saved or it is blank. */
export function resolveTranscriptCorrectionInstructions(settings: { voiceInputCorrectionPrompt?: string }): string {
  return settings.voiceInputCorrectionPrompt?.trim() || TRANSCRIPT_CORRECTION_INSTRUCTIONS
}

export function transcriptCorrectionMessages(
  text: string,
  instructions = TRANSCRIPT_CORRECTION_INSTRUCTIONS
): Parameters<ModelInterface['chat']>[0] {
  return [
    { role: 'system', content: instructions },
    { role: 'user', content: `<transcript>\n${text}\n</transcript>` },
  ]
}

/**
 * Asks the model to correct the transcript. Resolves with the transcript as recognized when the model fails, returns
 * nothing, finishes for any reason other than `stop`, takes longer than `timeoutMs`, or `signal` aborts. A response
 * from a model that reports no finish reason is accepted. `instructions` replaces the default correction prompt.
 * `deadline` aborting ends the correction the way `timeoutMs` does, for a caller that shortens the wait while the
 * correction runs. `onTimeout` is called once when either ends the correction; the transcript is kept even if it throws.
 */
export async function correctTranscript(
  text: string,
  createModel: () => Promise<Pick<ModelInterface, 'chat'>> | Pick<ModelInterface, 'chat'>,
  options: {
    signal: AbortSignal
    timeoutMs: number
    instructions?: string
    onTimeout?: () => void
    deadline?: AbortSignal
  }
): Promise<string> {
  if (options.signal.aborted) return text
  const controller = new AbortController()
  const abort = () => controller.abort()
  const timeOut = () => {
    if (controller.signal.aborted) return
    abort()
    try {
      options.onTimeout?.()
    } catch {
      // why: a failed notification must not hold back the transcript.
    }
  }
  const timer = setTimeout(timeOut, options.timeoutMs)
  options.signal.addEventListener('abort', abort)
  options.deadline?.addEventListener('abort', timeOut)
  if (options.deadline?.aborted) timeOut()
  const aborted = new Promise<string>((resolve) => controller.signal.addEventListener('abort', () => resolve('')))
  const request = async () => {
    const model = await createModel()
    const result = await model.chat(transcriptCorrectionMessages(text, options.instructions), {
      signal: controller.signal,
    })
    if (result.finishReason && result.finishReason !== 'stop') return ''
    return (result.contentParts ?? []).flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('')
  }
  try {
    const corrected = await Promise.race([request(), aborted])
    return (
      corrected
        .trim()
        .replace(/^<transcript>\s*/, '')
        .replace(/\s*<\/transcript>$/, '') || text
    )
  } catch {
    return text
  } finally {
    clearTimeout(timer)
    options.signal.removeEventListener('abort', abort)
    options.deadline?.removeEventListener('abort', timeOut)
  }
}
