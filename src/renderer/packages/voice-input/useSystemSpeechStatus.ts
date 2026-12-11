import { resolveVoiceInputLanguage, UNSUPPORTED_SYSTEM_SPEECH } from '@chatbox/core/domain/settings'
import { useQuery } from '@tanstack/react-query'
import platform from '@/platform'
import { useSettingsStore } from '@/stores/settingsStore'

export const SYSTEM_SPEECH_STATUS_KEY = 'system-speech-status'

/** On-device recognition status for a language; unsupported where the platform has no system recognizer. */
export function useSystemSpeechStatus(language: string | undefined) {
  const interfaceLanguage = useSettingsStore((state) => state.language)
  const locale = resolveVoiceInputLanguage(language, interfaceLanguage)
  return useQuery({
    queryKey: [SYSTEM_SPEECH_STATUS_KEY, locale],
    queryFn: () => platform.systemSpeech?.getStatus(locale) ?? UNSUPPORTED_SYSTEM_SPEECH,
    staleTime: 60_000,
  })
}
