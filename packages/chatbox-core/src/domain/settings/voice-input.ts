import { ChatboxAIAPIError } from '@shared/models/errors'
import { ModelProviderEnum } from '../../types/provider'

export type VoiceInputSelection = { provider: string; model: string }

export type VoiceInputEngine = { kind: 'system' } | { kind: 'cloud'; provider: string; model: string }

export const SYSTEM_VOICE_INPUT: VoiceInputSelection = { provider: 'system', model: 'system' }
export const CHATBOX_VOICE_INPUT: VoiceInputSelection = {
  provider: ModelProviderEnum.ChatboxAI,
  model: 'chatbox-asr-1',
}

export const MAX_VOICE_INPUT_SECONDS = 60

/** Recognition languages offered in settings, as BCP-47 tags. Unset follows the Chatbox interface language. */
export const VOICE_INPUT_LANGUAGES: { value: string; label: string }[] = [
  { value: 'zh-CN', label: '简体中文' },
  { value: 'zh-TW', label: '繁體中文' },
  { value: 'en-US', label: 'English' },
  { value: 'ja-JP', label: '日本語' },
  { value: 'ko-KR', label: '한국어' },
  { value: 'fr-FR', label: 'Français' },
  { value: 'de-DE', label: 'Deutsch' },
  { value: 'es-ES', label: 'Español' },
  { value: 'pt-BR', label: 'Português' },
  { value: 'ru-RU', label: 'Русский' },
  { value: 'it-IT', label: 'Italiano' },
]

/** Explicit recognition choices take precedence over the Chatbox interface language. */
export function resolveVoiceInputLanguage(language: string | undefined, interfaceLanguage: string): string {
  if (language) return language
  const locales: Record<string, string> = {
    en: 'en-US',
    'zh-Hans': 'zh-CN',
    'zh-Hant': 'zh-TW',
    ja: 'ja-JP',
    ko: 'ko-KR',
    ru: 'ru-RU',
    de: 'de-DE',
    fr: 'fr-FR',
    'pt-PT': 'pt-PT',
    es: 'es-ES',
    ar: 'ar-SA',
    'it-IT': 'it-IT',
    sv: 'sv-SE',
    'nb-NO': 'nb-NO',
    tr: 'tr-TR',
  }
  return locales[interfaceLanguage] ?? interfaceLanguage
}

export function isSystemVoiceInput(selection: VoiceInputSelection | undefined) {
  return selection?.provider === SYSTEM_VOICE_INPUT.provider
}

/** The license fields that tell whether the user has a paid Chatbox AI plan. */
export interface ChatboxAIPlanSettings {
  licenseKey?: string
  licenseDetail?: { plan?: string; name?: string } | null
  licensePlanName?: string
}

/**
 * Whether an activated license is a paid Chatbox AI plan. The Free plan does not include Chatbox AI transcription.
 * Licenses without a plan type are recognized by their plan name.
 */
export function hasPaidChatboxAIPlan(settings: ChatboxAIPlanSettings): boolean {
  if (!settings.licenseKey?.trim()) return false
  if (settings.licenseDetail?.plan) return settings.licenseDetail.plan !== 'free'
  return (settings.licenseDetail?.name || settings.licensePlanName || '').toLowerCase() !== 'chatbox ai free'
}

/**
 * The saved recognition choice as voice input uses it. Chatbox AI transcription needs a paid plan, so a Chatbox AI
 * choice saved before a downgrade counts as Auto instead of uploading audio the service will refuse.
 */
export function effectiveVoiceInputSelection(
  selection: VoiceInputSelection | undefined,
  chatboxAIPaid: boolean
): VoiceInputSelection | undefined {
  return selection?.provider === CHATBOX_VOICE_INPUT.provider && !chatboxAIPaid ? undefined : selection
}

/**
 * Whether the composer offers voice input. It is offered where on-device recognition exists, to paid Chatbox AI
 * users, and to users who chose a transcription model of their own provider. `systemAvailable` is whether the
 * device's on-device recognizer can take the recognition language, or undefined while it is still being checked.
 */
export function isVoiceInputOffered(options: {
  systemAvailable: boolean | undefined
  chatboxAIPaid: boolean
  selection: VoiceInputSelection | undefined
}): boolean {
  if (options.systemAvailable || options.chatboxAIPaid) return true
  const { selection } = options
  return !!selection && !isSystemVoiceInput(selection) && selection.provider !== CHATBOX_VOICE_INPUT.provider
}

/**
 * Picks the engine for one recording. A chosen engine is used as is, even when it is unavailable, so a
 * failure is reported instead of silently switching. Automatic selection only uses on-device recognition;
 * `null` means the user has to choose a cloud service first.
 */
export function resolveVoiceInputEngine(
  selection: VoiceInputSelection | undefined,
  systemAvailable: boolean
): VoiceInputEngine | null {
  if (!selection) return systemAvailable ? { kind: 'system' } : null
  if (isSystemVoiceInput(selection)) return { kind: 'system' }
  return { kind: 'cloud', provider: selection.provider, model: selection.model }
}

/** Cloud services take an ISO-639-1 hint (`zh`), while system recognizers take the full locale. */
export function cloudLanguageHint(language: string | undefined) {
  return language?.split('-')[0] || undefined
}

/** Scripts written without spaces between words, and their full-width punctuation. */
export const UNSPACED_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\u3000-\u303f\uff00-\uffef]/u

/**
 * Appends a transcript to the draft after a space. `replaces` is the exact text an earlier attempt on the same
 * recording put into the draft; the transcript takes its place where the draft contains it exactly once, so text
 * typed later is never changed.
 */
export function appendTranscript(draft: string, transcript: string, replaces?: string) {
  const text = transcript.trim()
  if (!text) return draft
  const at = replaces ? draft.indexOf(replaces) : -1
  if (replaces && at >= 0 && draft.indexOf(replaces, at + 1) < 0) {
    return draft.slice(0, at) + text + draft.slice(at + replaces.length)
  }
  if (!draft || /\s$/.test(draft)) return draft + text
  return `${draft} ${text}`
}

/** What the on-device recognizer can do for a language, as reported by the platform. */
export interface SystemSpeechStatus {
  engine: 'speech-transcriber' | 'sf-speech-recognizer' | 'android-speech-recognizer' | 'qwen3-asr' | null
  available: boolean
  locale?: string
  /**
   * The recognizer's own tag for `locale` (Android reports Mandarin as `cmn-Hans-CN`), to pass to its downloads and
   * recognition. Unset when the recognizer did not report its languages.
   */
  serviceLocale?: string
  localeSupported: boolean
  /** False when the system still has to download the language's recognition assets. */
  assetsInstalled: boolean
  /** The recognizer could not report its languages, so `assetsInstalled` is assumed rather than confirmed. */
  assetsUnverified?: boolean
  /** Progress from 0 to 1 of the model download Chatbox is running, while it runs. */
  downloadProgress?: number
  /** Why recognition is unavailable, when the other fields cannot tell. */
  unsupportedReason?: 'platform' | 'helper-missing' | 'check-failed'
}

/** The platform has no on-device recognizer. */
export const UNSUPPORTED_SYSTEM_SPEECH: SystemSpeechStatus = {
  engine: null,
  available: false,
  localeSupported: false,
  assetsInstalled: false,
  unsupportedReason: 'platform',
}

export type SystemSpeechUnsupportedReason =
  | NonNullable<SystemSpeechStatus['unsupportedReason']>
  | 'android-on-device'
  | 'service-unavailable'
  | 'language'

/** Why on-device recognition cannot be used, or undefined when it can. */
export function getSystemSpeechUnsupportedReason(
  status: SystemSpeechStatus
): SystemSpeechUnsupportedReason | undefined {
  if (status.available && status.localeSupported) return undefined
  if (status.unsupportedReason) return status.unsupportedReason
  if (status.available) return 'language'
  if (status.engine === 'android-speech-recognizer') return 'android-on-device'
  // The macOS helper reports no engine when neither recognizer handles the language on this Mac.
  return status.engine ? 'service-unavailable' : 'language'
}

/** Short reason with the next step, for status labels. */
export function describeSystemSpeechUnsupported(reason: SystemSpeechUnsupportedReason, t: (key: string) => string) {
  switch (reason) {
    case 'platform':
      return t("On-device recognition isn't available on this platform. Choose a cloud model in Default Models")
    case 'helper-missing':
      return t('The speech recognition component is missing. Reinstall Chatbox')
    case 'check-failed':
      return t("Couldn't check speech recognition. Try again later")
    case 'android-on-device':
      return t('Needs Android 13 or later with on-device speech recognition')
    case 'service-unavailable':
      return t('Unavailable right now. Check that Dictation is turned on in System Settings')
    case 'language':
      return t("The recognition language isn't supported. Choose another one in Default Models")
  }
}

function parseSpeechLocale(tag: string) {
  const [first = '', ...rest] = tag.replace(/_/g, '-').split('-')
  const language = first.toLowerCase()
  return {
    // Android recognition services report Mandarin as `cmn-Hans-CN`.
    language: language === 'cmn' ? 'zh' : language,
    region: rest.find((part) => /^([a-z]{2}|\d{3})$/i.test(part))?.toUpperCase(),
  }
}

/**
 * Finds `locale` among the tags a recognizer reports (`zh-CN`, `zh_CN`, `cmn-Hans-CN`). Regions must agree when
 * both sides name one; a region-less tag stands for every region of its language.
 */
export function findSpeechLocale(locale: string, candidates: readonly string[]): string | undefined {
  const target = parseSpeechLocale(locale)
  const sameLanguage = candidates.filter((candidate) => parseSpeechLocale(candidate).language === target.language)
  return (
    sameLanguage.find((candidate) => parseSpeechLocale(candidate).region === target.region) ??
    sameLanguage.find((candidate) => !target.region || !parseSpeechLocale(candidate).region)
  )
}

/** Languages an on-device recognizer reports: everything it can recognize, and what is ready to run offline. */
export interface SystemSpeechLocales {
  engine: SystemSpeechStatus['engine']
  /** False when the device has no on-device recognition service. */
  available: boolean
  locales: readonly string[]
  installedLocales: readonly string[]
}

/**
 * Status of one language from a recognizer's language lists. Some recognition services cannot report their
 * languages and return empty lists; the language is then left for the recognizer itself to accept or refuse,
 * which stays on the device because only on-device recognizers are used.
 */
export function systemSpeechStatusFromLocales(locale: string, report: SystemSpeechLocales): SystemSpeechStatus {
  if (!report.available) {
    return { engine: report.engine, available: false, localeSupported: false, assetsInstalled: false }
  }
  const unknown = report.locales.length === 0 && report.installedLocales.length === 0
  const installedLocale = findSpeechLocale(locale, report.installedLocales)
  const serviceLocale = installedLocale ?? findSpeechLocale(locale, report.locales)
  const installed = unknown || installedLocale !== undefined
  const supported = installed || serviceLocale !== undefined
  return {
    engine: report.engine,
    available: true,
    locale,
    ...(serviceLocale ? { serviceLocale } : {}),
    localeSupported: supported,
    assetsInstalled: installed,
    ...(unknown ? { assetsUnverified: true } : {}),
  }
}

export type SystemSpeechErrorCode = 'unsupported' | 'permission-denied' | 'timeout' | 'failed'

/** A failure keeps in `text` what was recognized before it, when anything was. */
export type SystemSpeechResult = { text: string } | { error: string; code: SystemSpeechErrorCode; text?: string }

export class SystemSpeechError extends Error {
  constructor(
    message: string,
    public readonly code: SystemSpeechErrorCode,
    /** What was recognized before the failure. */
    public readonly text = ''
  ) {
    super(message)
  }
}

/** Chatbox AI statuses whose fix is a plan change or another provider: invalid license and free-tier restriction. */
const CHATBOX_PLAN_STATUSES: ReadonlySet<number> = new Set([401, 403, 450])

/**
 * Readable message for a failed transcription, and whether it is a Chatbox AI account problem that retrying will
 * not fix. Service errors carry their JSON body in `responseBody`, or in `message` for coded Chatbox AI errors; Chatbox
 * AI states the reason in `error.detail`.
 */
export function describeVoiceInputError(error: unknown, provider?: string): { message: string; chatboxPlan: boolean } {
  const raw =
    (error as { responseBody?: string }).responseBody ??
    (error instanceof ChatboxAIAPIError ? error.message : undefined)
  let message = error instanceof Error ? error.message : String(error)
  if (raw) {
    try {
      const body = JSON.parse(raw)
      const serviceMessage = [body?.error?.message, body?.error?.detail, body?.message].find(
        (candidate): candidate is string => typeof candidate === 'string' && candidate.trim() !== ''
      )
      if (serviceMessage) message = serviceMessage
    } catch {
      // Not JSON; keep the error message.
    }
  }
  const status = (error as { statusCode?: number }).statusCode
  const chatboxPlan =
    provider === ModelProviderEnum.ChatboxAI &&
    (error instanceof ChatboxAIAPIError || (status !== undefined && CHATBOX_PLAN_STATUSES.has(status)))
  return { message, chatboxPlan }
}
