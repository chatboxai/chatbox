import {
  CHATBOX_VOICE_INPUT,
  cloudLanguageHint,
  correctTranscript,
  describeSpeechDownloadError,
  describeSystemSpeechFailure,
  describeVoiceInputError,
  effectiveVoiceInputSelection,
  hasPaidChatboxAIPlan,
  isSystemVoiceInput,
  MAX_VOICE_INPUT_SECONDS,
  resolveTranscriptCorrectionInstructions,
  resolveTranscriptCorrectionModel,
  resolveVoiceInputEngine,
  resolveVoiceInputLanguage,
  SEND_TRANSCRIPT_WAIT_MS,
  STOP_TRANSCRIPT_WAIT_MS,
  SystemSpeechError,
  type SystemSpeechStatus,
  TRANSCRIPT_CORRECTION_TIMEOUT_MS,
  TranscriptionUnsupportedError,
  UNSUPPORTED_SYSTEM_SPEECH,
  VOICE_INPUT_LANGUAGES,
  type VoiceInputEngine,
} from '@chatbox/core/domain/settings'
import type { TFunction } from 'i18next'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { createModel } from '@/adapters'
import { type Recording, startRecording } from '@/packages/voice-input/recorder'
import platform from '@/platform'
import type { LiveSpeechSession } from '@/platform/interfaces'
import { settingsStore } from '@/stores/settingsStore'
import * as toastActions from '@/stores/toastActions'

export type VoiceInputPhase =
  | 'idle'
  | 'checking'
  | 'choose-engine'
  | 'needs-assets'
  | 'downloading'
  | 'recording'
  | 'transcribing'
  | 'correcting'
  | 'error'

export interface VoiceInputError {
  message: string
  detail?: string
  /** Follow-up the error bar offers besides retrying or dismissing. */
  action?: 'microphone-settings' | 'speech-settings' | 'chatbox-plan' | 'choose-engine'
  /** The text recognized before the failure was added to the draft. */
  kept?: boolean
}

export const VOICE_INPUT_PLATFORMS: ReadonlySet<string> = new Set(['desktop', 'web', 'mobile'])

/** Input level at or above which the microphone counts as hearing sound. */
const SOUND_LEVEL = 0.1
/** How long the input stays below `SOUND_LEVEL` before the user is told no sound is coming in. */
const SILENCE_HINT_MS = 3000

const MICROPHONE_SETTINGS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'
const SPEECH_SETTINGS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition'

export function openPrivacySettings(action: 'microphone-settings' | 'speech-settings') {
  // Mobile grants both from the app's own page in the system settings.
  if (platform.systemSpeech?.kind === 'live') return void platform.systemSpeech.openSettings()
  void platform.openLink(action === 'microphone-settings' ? MICROPHONE_SETTINGS_URL : SPEECH_SETTINGS_URL)
}

function languageLabel(locale: string) {
  return VOICE_INPUT_LANGUAGES.find((item) => item.value === locale)?.label ?? locale
}

function recognitionLanguage() {
  const settings = settingsStore.getState()
  return resolveVoiceInputLanguage(settings.voiceInputLanguage, settings.language)
}

function toVoiceInputError(error: unknown, engine: VoiceInputEngine, t: TFunction): VoiceInputError {
  if (error instanceof SystemSpeechError) {
    if (error.code === 'timeout') {
      return { message: t('Speech recognition did not return a final transcript.') }
    }
    if (error.code === 'permission-denied') {
      return {
        message: t('Microphone or speech recognition access is turned off for Chatbox.'),
        action: 'speech-settings',
      }
    }
    if (error.code === 'unsupported') {
      return {
        message: t(
          'On-device speech recognition is not available for this language on this device, or Dictation is turned off in Settings.'
        ),
        action: 'choose-engine',
      }
    }
    return { message: describeSystemSpeechFailure(t), detail: error.message }
  }
  const { message, detail, chatboxPlan } = describeVoiceInputError(
    error,
    t,
    engine.kind === 'cloud' ? engine.provider : undefined
  )
  return chatboxPlan ? { message, detail, action: 'chatbox-plan' } : { message, detail }
}

async function transcribe(engine: VoiceInputEngine, wav: Uint8Array, signal: AbortSignal) {
  const language = recognitionLanguage()
  if (engine.kind === 'system') {
    if (platform.systemSpeech?.kind !== 'file') {
      throw new SystemSpeechError('On-device speech recognition is not available on this device', 'unsupported')
    }
    return platform.systemSpeech.transcribe(wav, { locale: language, signal })
  }
  const model = await createModel({ provider: engine.provider, modelId: engine.model })
  if (!model.transcribe) throw new TranscriptionUnsupportedError(model.name)
  return model.transcribe(wav, { mediaType: 'audio/wav', language: cloudLanguageHint(language), signal })
}

/**
 * Records one dictation and appends its text to the draft. Automatic mode only uses on-device recognition;
 * without it the user picks a cloud service first. A chosen engine is never swapped after a failure.
 * On-device recognition either transcribes the finished recording (macOS) or listens live and shows the text
 * while the user speaks (mobile); a cloud service always gets the finished recording. When correction is turned on,
 * the fast model (or `chatModel`) fixes recognition errors before the text is delivered. `stopAndSend` finishes the
 * dictation and delivers its text with `send` set, waiting only briefly for a final transcript or correction.
 * Recognized text is never dropped: a transcription canceled or unmounted while running still delivers what it
 * recognized, and unmounting delivers the text of a live recognition.
 */
export function useVoiceInput(
  /**
   * Called also after unmount. `replaces` is the exact text an earlier failed attempt on the same recording
   * delivered, which this text supersedes.
   */
  onTranscript: (text: string, send: boolean, replaces?: string) => void,
  chatModel?: { provider?: string; modelId?: string }
) {
  const keepsUnconfirmedTranscriptInDraft =
    platform.systemSpeech?.kind === 'live' && platform.systemSpeech.keepsUnconfirmedTranscriptInDraft
  const { t } = useTranslation()
  const onTranscriptRef = useRef(onTranscript)
  onTranscriptRef.current = onTranscript
  const chatModelRef = useRef(chatModel)
  chatModelRef.current = chatModel

  const [phase, setPhase] = useState<VoiceInputPhase>('idle')
  const [elapsed, setElapsed] = useState(0)
  // The input level (0–1) is read by the meter on each frame, so samples do not re-render the composer.
  const levelRef = useRef(0)
  const lastSoundAtRef = useRef(0)
  const [silent, setSilent] = useState(false)
  const [error, setError] = useState<VoiceInputError>()
  const [downloadProgress, setDownloadProgress] = useState(0)
  const [assetsLocale, setAssetsLocale] = useState<string>()
  const [assetsEngine, setAssetsEngine] = useState<SystemSpeechStatus['engine']>(null)
  // Set when the device has on-device recognition but not for this language.
  const [missingLanguage, setMissingLanguage] = useState<string>()
  // Text recognized so far during live recognition; undefined while recording for a finished-file engine.
  const [partial, setPartial] = useState<string>()
  const partialRef = useRef('')

  const recordingRef = useRef<Recording>()
  const sessionRef = useRef<LiveSpeechSession>()
  const engineRef = useRef<VoiceInputEngine>()
  const wavRef = useRef<Uint8Array>()
  // What a failed transcription of `wavRef` recognized and the text it delivered for that, which a retry replaces.
  const deliveredRef = useRef<{ recognized: string; text: string }>()
  const abortRef = useRef<AbortController>()
  const correctionRef = useRef<AbortController>()
  /** Aborted when sending stops waiting for the correction in progress, which then counts as timed out. */
  const correctionDeadlineRef = useRef<AbortController>()
  const timerRef = useRef<ReturnType<typeof setInterval>>()
  // Bumped by every start, cancel and unmount; an async step whose generation is no longer current stops there.
  const opRef = useRef(0)
  // Generation whose transcript is sent as soon as it is delivered.
  const sendOpRef = useRef<number>()

  const setLevel = useCallback((level: number) => {
    levelRef.current = level
    if (level >= SOUND_LEVEL) lastSoundAtRef.current = Date.now()
  }, [])

  /**
   * Delivers a finished transcript once, after the optional correction, and returns the delivered text. A superseded
   * operation (canceled or unmounted) delivers its text as recognized and leaves the phase alone.
   */
  const deliver = useCallback(
    async (op: number, transcript: string, replaces?: string, correct = true) => {
      let text = transcript
      const correction =
        correct && text && op === opRef.current
          ? resolveTranscriptCorrectionModel(settingsStore.getState(), chatModelRef.current)
          : undefined
      if (correction) {
        const controller = new AbortController()
        correctionRef.current = controller
        const deadline = new AbortController()
        correctionDeadlineRef.current = deadline
        // Shown while it is being corrected.
        setPartial(text)
        setPhase('correcting')
        text = await correctTranscript(text, () => createModel(correction), {
          signal: controller.signal,
          deadline: deadline.signal,
          timeoutMs: sendOpRef.current === op ? SEND_TRANSCRIPT_WAIT_MS : TRANSCRIPT_CORRECTION_TIMEOUT_MS,
          instructions: resolveTranscriptCorrectionInstructions(settingsStore.getState()),
          onTimeout: () => toastActions.add(t('Correction timed out. The original transcript was kept.')),
        })
      }
      const current = op === opRef.current
      const send = current && sendOpRef.current === op
      if (current) {
        setPartial(undefined)
        setPhase('idle')
      }
      if (text || send) onTranscriptRef.current(text, send, text ? replaces : undefined)
      if (current && !text && !replaces) toastActions.add(t('No speech was recognized.'))
      // As the draft holds it, so a retry finds this text there.
      return text.trim()
    },
    [t]
  )

  /** Reports a failure after appending the text recognized before it, so that text is never lost. */
  const fail = useCallback(
    async (op: number, error: VoiceInputError, recognized: string) => {
      if (keepsUnconfirmedTranscriptInDraft && sendOpRef.current === op) sendOpRef.current = undefined
      if (recognized) {
        await deliver(op, recognized, undefined, !keepsUnconfirmedTranscriptInDraft)
        if (op !== opRef.current) return
      }
      setError({ ...error, kept: Boolean(recognized) })
      setPhase('error')
    },
    [deliver, keepsUnconfirmedTranscriptInDraft]
  )

  const runTranscription = useCallback(
    async (engine: VoiceInputEngine, wav: Uint8Array) => {
      const op = opRef.current
      const delivered = deliveredRef.current
      const controller = new AbortController()
      abortRef.current = controller
      setPhase('transcribing')
      try {
        const text = await transcribe(engine, wav, controller.signal)
        if (op === opRef.current) wavRef.current = undefined
        await deliver(op, text, delivered?.text)
      } catch (e) {
        const recognized = e instanceof SystemSpeechError ? e.text : ''
        if (op === opRef.current) sendOpRef.current = undefined
        // A failure delivers its text unless an earlier attempt on the same recording already got as far.
        if (recognized.length > (delivered?.recognized.length ?? 0)) {
          const text = await deliver(op, recognized, delivered?.text)
          if (text && op === opRef.current) deliveredRef.current = { recognized, text }
        }
        if (op !== opRef.current) return
        setError({ ...toVoiceInputError(e, engine, t), kept: Boolean(deliveredRef.current) })
        setPhase('error')
      }
    },
    [deliver, t]
  )

  /** Ends a live recognition that has not delivered its final text yet with the text it recognized so far. */
  const finishSession = useCallback(
    (op: number, session: LiveSpeechSession) => {
      if (op !== opRef.current || sessionRef.current !== session) return
      sessionRef.current = undefined
      session.cancel()
      setPartial(undefined)
      if (keepsUnconfirmedTranscriptInDraft && partialRef.current) {
        void fail(op, { message: t('Speech recognition did not return a final transcript.') }, partialRef.current)
        return
      }
      void deliver(op, partialRef.current)
    },
    [deliver, fail, keepsUnconfirmedTranscriptInDraft, t]
  )

  const stop = useCallback(() => {
    const session = sessionRef.current
    if (session) {
      // The session's result settles the phase once the recognizer delivers its final text.
      clearInterval(timerRef.current)
      setPhase('transcribing')
      session.stop()
      const op = opRef.current
      setTimeout(() => finishSession(op, session), STOP_TRANSCRIPT_WAIT_MS)
      return
    }
    const recording = recordingRef.current
    const engine = engineRef.current
    if (!recording || !engine) return
    recordingRef.current = undefined
    clearInterval(timerRef.current)
    setLevel(0)
    const wav = recording.stop()
    wavRef.current = wav
    deliveredRef.current = undefined
    void runTranscription(engine, wav)
  }, [finishSession, runTranscription, setLevel])

  const startTimer = useCallback(() => {
    const startedAt = Date.now()
    lastSoundAtRef.current = startedAt
    setElapsed(0)
    setSilent(false)
    setPhase('recording')
    timerRef.current = setInterval(() => {
      const now = Date.now()
      const seconds = Math.floor((now - startedAt) / 1000)
      setElapsed(seconds)
      setSilent(now - lastSoundAtRef.current >= SILENCE_HINT_MS)
      if (seconds >= MAX_VOICE_INPUT_SECONDS) {
        toastActions.add(t('Recording stopped at the 1-minute limit.'))
        stop()
      }
    }, 250)
  }, [stop, t])

  const listen = useCallback(
    async (engine: VoiceInputEngine, op: number) => {
      if (platform.systemSpeech?.kind !== 'live') return
      partialRef.current = ''
      let session: LiveSpeechSession
      try {
        // Aborted by cancel and unmount, so a superseded start never takes over the native recognizer.
        const controller = new AbortController()
        abortRef.current = controller
        session = await platform.systemSpeech.listen({
          locale: recognitionLanguage(),
          onPartial: (text) => {
            if (op !== opRef.current || (keepsUnconfirmedTranscriptInDraft && !text.trim())) return
            partialRef.current = text
            setPartial(text)
          },
          onLevel: setLevel,
          signal: controller.signal,
        })
      } catch (e) {
        if (op !== opRef.current) return
        setError(toVoiceInputError(e, engine, t))
        setPhase('error')
        return
      }
      if (op !== opRef.current) {
        session.cancel()
        return
      }
      sessionRef.current = session
      engineRef.current = engine
      wavRef.current = undefined
      setPartial(partialRef.current)
      startTimer()
      const settle = () => {
        sessionRef.current = undefined
        clearInterval(timerRef.current)
        setPartial(undefined)
      }
      // A session the send fallback has already finished delivers nothing more.
      const current = () => op === opRef.current && sessionRef.current === session
      session.result.then(
        (text) => {
          if (!current()) return
          settle()
          if (keepsUnconfirmedTranscriptInDraft && !text.trim() && partialRef.current) {
            void fail(op, { message: t('Speech recognition did not return a final transcript.') }, partialRef.current)
            return
          }
          void deliver(op, text)
        },
        (e: unknown) => {
          if (!current()) return
          settle()
          const recognized = (e instanceof SystemSpeechError && e.text) || partialRef.current
          // Sending was already requested: send what was recognized instead of reporting the failure.
          if (!keepsUnconfirmedTranscriptInDraft && sendOpRef.current === op) return void deliver(op, recognized)
          void fail(op, toVoiceInputError(e, engine, t), recognized)
        }
      )
    },
    [deliver, fail, keepsUnconfirmedTranscriptInDraft, setLevel, startTimer, t]
  )

  const record = useCallback(
    async (engine: VoiceInputEngine, op: number) => {
      if (engine.kind === 'system' && platform.systemSpeech?.kind === 'live') return listen(engine, op)
      const microphoneAllowed = !platform.requestMicrophoneAccess || (await platform.requestMicrophoneAccess())
      if (op !== opRef.current) return
      if (!microphoneAllowed) {
        setError({ message: t('Microphone access is turned off for Chatbox.'), action: 'microphone-settings' })
        setPhase('error')
        return
      }
      let recording: Recording
      try {
        recording = await startRecording(setLevel)
      } catch (e) {
        if (op !== opRef.current) return
        const denied = e instanceof DOMException && e.name === 'NotAllowedError'
        setError(
          denied ? { message: t('Microphone access is turned off for Chatbox.') } : describeVoiceInputError(e, t)
        )
        setPhase('error')
        return
      }
      if (op !== opRef.current) {
        recording.cancel()
        return
      }
      recordingRef.current = recording
      engineRef.current = engine
      wavRef.current = undefined
      startTimer()
    },
    [listen, setLevel, startTimer, t]
  )

  const start = useCallback(async () => {
    const op = ++opRef.current
    setError(undefined)
    setPhase('checking')
    const settings = settingsStore.getState()
    const voiceInputModel = effectiveVoiceInputSelection(settings.voiceInputModel, hasPaidChatboxAIPlan(settings))
    const locale = recognitionLanguage()
    const systemSpeech = !voiceInputModel || isSystemVoiceInput(voiceInputModel) ? platform.systemSpeech : undefined
    const status: SystemSpeechStatus = systemSpeech ? await systemSpeech.getStatus(locale) : UNSUPPORTED_SYSTEM_SPEECH
    if (op !== opRef.current) return
    const engine = resolveVoiceInputEngine(voiceInputModel, status.available && status.localeSupported)
    if (!engine) {
      setMissingLanguage(status.available ? languageLabel(locale) : undefined)
      setPhase('choose-engine')
      return
    }
    if (engine.kind === 'system') {
      if (!status.available || !status.localeSupported) {
        setError({
          message: t(
            'On-device speech recognition is not available for this language on this device, or Dictation is turned off in Settings.'
          ),
          action: 'choose-engine',
        })
        setPhase('error')
        return
      }
      if (!status.assetsInstalled) {
        if (!systemSpeech?.prepare) {
          // iOS installs on-device speech models for dictation languages; apps cannot download them.
          setError({
            message: t(
              'On-device recognition for {{language}} is not ready. In Settings > General > Keyboard, turn on Enable Dictation and add a {{language}} keyboard, then try again.',
              { language: languageLabel(locale) }
            ),
            action: 'choose-engine',
          })
          setPhase('error')
          return
        }
        setAssetsLocale(status.locale ?? locale)
        setAssetsEngine(status.engine)
        setPhase('needs-assets')
        return
      }
    }
    await record(engine, op)
  }, [record, t])

  const cancel = useCallback(() => {
    // Skipping the correction keeps the transcript as recognized.
    if (phase === 'correcting') return void correctionRef.current?.abort()
    opRef.current++
    clearInterval(timerRef.current)
    recordingRef.current?.cancel()
    recordingRef.current = undefined
    sessionRef.current?.cancel()
    sessionRef.current = undefined
    abortRef.current?.abort()
    wavRef.current = undefined
    setPartial(undefined)
    setLevel(0)
    setError(undefined)
    setPhase('idle')
  }, [phase, setLevel])

  const retry = useCallback(() => {
    const engine = engineRef.current
    const wav = wavRef.current
    setError(undefined)
    if (engine && wav) {
      void runTranscription(engine, wav)
    } else {
      void start()
    }
  }, [runTranscription, start])

  const chooseChatboxAI = useCallback(() => {
    settingsStore.getState().setSettings({ voiceInputModel: CHATBOX_VOICE_INPUT })
    void start()
  }, [start])

  const downloadAssets = useCallback(async () => {
    const systemSpeech = platform.systemSpeech
    if (!systemSpeech?.prepare) return
    const op = ++opRef.current
    // why: the download must target the language the prompt named, not one chosen after it appeared.
    const locale = assetsLocale ?? recognitionLanguage()
    setDownloadProgress(0)
    setPhase('downloading')
    try {
      await systemSpeech.prepare(locale, setDownloadProgress)
      // Android may only open the system download flow or queue the download, so check what is installed now.
      const status = await systemSpeech.getStatus(locale)
      if (op !== opRef.current) return
      setPhase('idle')
      toastActions.add(
        status.assetsInstalled && !status.assetsUnverified
          ? t('Speech recognition is ready. Click the microphone to start.')
          : t('Finish downloading speech recognition for {{language}} in the system, then try voice input again.', {
              language: languageLabel(locale),
            })
      )
    } catch (e) {
      if (op !== opRef.current) return
      setError({
        message: describeSpeechDownloadError(locale, settingsStore.getState().language, t),
        detail: describeVoiceInputError(e, t).detail,
      })
      setPhase('error')
    }
  }, [assetsLocale, t])

  const toggle = useCallback(() => {
    if (phase === 'recording') stop()
    else if (phase === 'idle' || phase === 'error') void start()
  }, [phase, start, stop])

  const stopAndSend = useCallback(() => {
    const op = opRef.current
    sendOpRef.current = op
    if (phase === 'recording') stop()
    if (phase === 'correcting') {
      const deadline = correctionDeadlineRef.current
      setTimeout(() => deadline?.abort(), SEND_TRANSCRIPT_WAIT_MS)
    }
    const session = sessionRef.current
    if (!session) return
    setTimeout(() => finishSession(op, session), SEND_TRANSCRIPT_WAIT_MS)
  }, [finishSession, phase, stop])

  useEffect(() => {
    if (phase !== 'recording' && phase !== 'transcribing' && phase !== 'correcting') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        cancel()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [phase, cancel])

  // The web view stops delivering microphone audio in the background, so a recording ends when the app is hidden.
  useEffect(() => {
    if (phase !== 'recording' || platform.type !== 'mobile') return
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden' && recordingRef.current) stop()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => document.removeEventListener('visibilitychange', onVisibilityChange)
  }, [phase, stop])

  // A transcription in progress keeps running and delivers its text after unmount.
  useEffect(
    () => () => {
      opRef.current++
      clearInterval(timerRef.current)
      recordingRef.current?.cancel()
      if (sessionRef.current) {
        sessionRef.current.cancel()
        if (partialRef.current) onTranscriptRef.current(partialRef.current, false)
      }
      if (!wavRef.current) abortRef.current?.abort()
      correctionRef.current?.abort()
    },
    []
  )

  return {
    phase,
    elapsed,
    levelRef,
    silent,
    partial,
    error,
    downloadProgress,
    assetsLocale,
    assetsEngine,
    missingLanguage,
    toggle,
    stop,
    stopAndSend,
    cancel,
    retry,
    chooseChatboxAI,
    downloadAssets,
  }
}

export type VoiceInputController = ReturnType<typeof useVoiceInput>
