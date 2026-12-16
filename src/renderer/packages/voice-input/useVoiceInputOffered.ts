import { hasPaidChatboxAIPlan, isVoiceInputOffered } from '@chatbox/core/domain/settings'
import { useSettingsStore } from '@/stores/settingsStore'
import { useSystemSpeechStatus } from './useSystemSpeechStatus'

/** Whether the composer shows the microphone; see `isVoiceInputOffered`. */
export function useVoiceInputOffered() {
  const selection = useSettingsStore((state) => state.voiceInputModel)
  const language = useSettingsStore((state) => state.voiceInputLanguage)
  const chatboxAIPaid = useSettingsStore(hasPaidChatboxAIPlan)
  const { data: status } = useSystemSpeechStatus(language)
  const systemAvailable = status?.available && status.localeSupported
  return isVoiceInputOffered({ systemAvailable, chatboxAIPaid, selection })
}
