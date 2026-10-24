import {
  CHATBOX_VOICE_INPUT,
  describeSystemSpeechUnsupported,
  getSystemSpeechUnsupportedReason,
  SYSTEM_VOICE_INPUT,
  type SystemSpeechStatus,
  VOICE_INPUT_LANGUAGES,
  type VoiceInputSelection,
} from '@chatbox/core/domain/settings'
import { Stack, Switch } from '@mantine/core'
import type { ProviderInfo } from '@shared/types'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { AdaptiveSelect } from '@/components/AdaptiveSelect'
import { useProviders } from '@/hooks/useProviders'
import { useSystemSpeechStatus } from '@/packages/voice-input/useSystemSpeechStatus'
import { useSettingsStore } from '@/stores/settingsStore'

const AUTO = 'auto'
const FOLLOW_CHATBOX = 'chatbox-language'

function toValue(selection: VoiceInputSelection | undefined) {
  return selection ? `${selection.provider}::${selection.model}` : AUTO
}

function fromValue(value: string): VoiceInputSelection | undefined {
  if (value === AUTO) return undefined
  const [provider, ...model] = value.split('::')
  return { provider, model: model.join('::') }
}

export function systemSpeechStatusText(status: SystemSpeechStatus | undefined, t: TFunction) {
  if (!status) return t('Checking…')
  const reason = getSystemSpeechUnsupportedReason(status)
  if (reason) return describeSystemSpeechUnsupported(reason, t)
  if (!status.assetsInstalled) return systemSpeechDownloadText(status, t)
  return t('Available')
}

export function systemSpeechDownloadText(status: SystemSpeechStatus, t: TFunction) {
  return status.engine === 'qwen3-asr'
    ? t('Model download needed (940 MB)')
    : t('Language resources need to be downloaded')
}

/** Qwen3-ASR runs inside Chatbox rather than the operating system, so it is named after the model. */
export function systemSpeechEngineLabel(status: SystemSpeechStatus | undefined, t: TFunction) {
  return status?.engine === 'qwen3-asr' ? t('Qwen3-ASR (on-device)') : t('System speech recognition')
}

export function transcriptionModelOptions(providers: ProviderInfo[]) {
  return providers.flatMap((provider) =>
    (provider.models || [])
      .filter((model) => model.type === 'transcription')
      .map((model) => ({
        value: toValue({ provider: provider.id, model: model.modelId }),
        label: `${provider.name} / ${model.nickname || model.modelId}`,
      }))
  )
}

/** Engine and language pickers for the speech recognition slot. Automatic never sends audio to a cloud service. */
export function VoiceInputSlotSelector({ disabled }: { disabled?: boolean }) {
  const { t } = useTranslation()
  const voiceInputModel = useSettingsStore((state) => state.voiceInputModel)
  const voiceInputLanguage = useSettingsStore((state) => state.voiceInputLanguage)
  const voiceInputCorrection = useSettingsStore((state) => state.voiceInputCorrection)
  const setSettings = useSettingsStore((state) => state.setSettings)
  const { providers } = useProviders()
  const { data: status } = useSystemSpeechStatus(voiceInputLanguage)

  const options = [
    { value: AUTO, label: t('Auto (on-device only)') },
    {
      value: toValue(SYSTEM_VOICE_INPUT),
      label: `${systemSpeechEngineLabel(status, t)} · ${systemSpeechStatusText(status, t)}`,
    },
    { value: toValue(CHATBOX_VOICE_INPUT), label: 'Chatbox AI' },
    ...transcriptionModelOptions(providers),
  ]
  const value = toValue(voiceInputModel)
  if (!options.some((option) => option.value === value)) {
    options.push({ value, label: `${voiceInputModel?.provider} / ${voiceInputModel?.model}` })
  }

  return (
    <Stack gap="xs" className="w-full">
      <AdaptiveSelect
        aria-label={t('Speech recognition') ?? undefined}
        comboboxProps={{ withinPortal: true, withArrow: true }}
        data={options}
        value={value}
        disabled={disabled}
        allowDeselect={false}
        onChange={(next) => next && setSettings({ voiceInputModel: fromValue(next) })}
        w="100%"
      />
      <AdaptiveSelect
        label={t('Recognition language')}
        comboboxProps={{ withinPortal: true, withArrow: true }}
        data={[{ value: FOLLOW_CHATBOX, label: t('Follow Chatbox language') }, ...VOICE_INPUT_LANGUAGES]}
        value={voiceInputLanguage ?? FOLLOW_CHATBOX}
        disabled={disabled}
        allowDeselect={false}
        onChange={(next) => next && setSettings({ voiceInputLanguage: next === FOLLOW_CHATBOX ? undefined : next })}
        w="100%"
      />
      <Switch
        label={t('Correct recognition errors with AI')}
        description={t(
          'Sends each transcript to the fast model, or the current chat model if none is set, to fix misheard words and punctuation.'
        )}
        checked={voiceInputCorrection}
        disabled={disabled}
        onChange={(event) => setSettings({ voiceInputCorrection: event.currentTarget.checked })}
      />
    </Stack>
  )
}
