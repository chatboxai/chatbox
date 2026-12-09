import {
  CHATBOX_VOICE_INPUT,
  describeSystemSpeechUnsupported,
  effectiveVoiceInputSelection,
  getSystemSpeechUnsupportedReason,
  hasPaidChatboxAIPlan,
  isSystemVoiceInput,
  resolveVoiceInputLanguage,
  SYSTEM_VOICE_INPUT,
  type SystemSpeechStatus,
  TRANSCRIPT_CORRECTION_INSTRUCTIONS,
  VOICE_INPUT_LANGUAGES,
  type VoiceInputSelection,
} from '@chatbox/core/domain/settings'
import { Button, CheckIcon, Flex, Loader, Stack, Switch, Text, Textarea } from '@mantine/core'
import type { ProviderInfo } from '@shared/types'
import type { TFunction } from 'i18next'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { AdaptiveSelect } from '@/components/AdaptiveSelect'
import { useProviders } from '@/hooks/useProviders'
import { useSystemSpeechDownload } from '@/packages/voice-input/useSystemSpeechDownload'
import { useSystemSpeechStatus } from '@/packages/voice-input/useSystemSpeechStatus'
import platform from '@/platform'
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

function SystemSpeechLanguageStatus({ status }: { status: SystemSpeechStatus }) {
  const { t } = useTranslation()
  const locale = useSettingsStore((state) => resolveVoiceInputLanguage(state.voiceInputLanguage, state.language))
  const { progress, error, errorDetail, download } = useSystemSpeechDownload(locale)
  const reason = getSystemSpeechUnsupportedReason(status)

  let content: ReactNode
  if (progress !== undefined) {
    content = (
      <>
        <Loader size={12} />
        <Text fz={12} c="chatbox-secondary">
          {progress > 0 ? t('Downloading… {{percent}}%', { percent: Math.round(progress * 100) }) : t('Downloading')}
        </Text>
      </>
    )
  } else if (error) {
    content = (
      <>
        <Text fz={12} c="chatbox-error" title={errorDetail}>
          {error}
        </Text>
        <Button size="compact-xs" variant="default" onClick={() => void download()}>
          {t('Retry')}
        </Button>
      </>
    )
  } else if (reason) {
    content = (
      <Text fz={12} c="chatbox-tertiary">
        {reason === 'language'
          ? t("This language isn't supported on this device")
          : describeSystemSpeechUnsupported(reason, t)}
      </Text>
    )
  } else if (!status.assetsInstalled) {
    content = (
      <>
        <Text fz={12} c="chatbox-secondary">
          {systemSpeechDownloadText(status, t)}
        </Text>
        <Button size="compact-xs" variant="light" onClick={() => void download()}>
          {t('Download')}
        </Button>
      </>
    )
  } else {
    content = (
      <Text fz={12} c="chatbox-success">
        {t('Ready')}
      </Text>
    )
  }

  return (
    <Flex align="center" gap={8} wrap="wrap" className="min-h-7" role="status" aria-live="polite">
      {content}
    </Flex>
  )
}

/** Engine and language pickers for the speech recognition slot. Automatic never sends audio to a cloud service. */
export function VoiceInputSlotSelector({ disabled }: { disabled?: boolean }) {
  const { t } = useTranslation()
  const voiceInputModel = useSettingsStore((state) => state.voiceInputModel)
  const voiceInputLanguage = useSettingsStore((state) => state.voiceInputLanguage)
  const voiceInputCorrection = useSettingsStore((state) => state.voiceInputCorrection)
  const voiceInputCorrectionPrompt = useSettingsStore((state) => state.voiceInputCorrectionPrompt)
  const chatboxAIPaid = useSettingsStore(hasPaidChatboxAIPlan)
  const setSettings = useSettingsStore((state) => state.setSettings)
  const { providers } = useProviders()
  const { data: status } = useSystemSpeechStatus(voiceInputLanguage)

  const chatboxAIAllowed = chatboxAIPaid
  const hideUnavailableSystemRecognition = !chatboxAIAllowed && status !== undefined && !status.available
  const selection = effectiveVoiceInputSelection(voiceInputModel, chatboxAIAllowed)
  const chatboxOptionValue = toValue(CHATBOX_VOICE_INPUT)
  const options: { value: string; label: string; disabled?: boolean }[] = [
    { value: AUTO, label: t('Auto (on-device only)') },
    ...(hideUnavailableSystemRecognition
      ? []
      : [
          {
            value: toValue(SYSTEM_VOICE_INPUT),
            label: `${systemSpeechEngineLabel(status, t)} · ${systemSpeechStatusText(status, t)}`,
          },
        ]),
    { value: chatboxOptionValue, label: 'Chatbox AI', disabled: !chatboxAIPaid },
    ...transcriptionModelOptions(providers),
  ]
  const value = hideUnavailableSystemRecognition && isSystemVoiceInput(selection) ? AUTO : toValue(selection)
  const showsLanguageStatus =
    platform.systemSpeech?.kind === 'file' &&
    status !== undefined &&
    status.engine !== 'qwen3-asr' &&
    status.unsupportedReason !== 'platform' &&
    (selection === undefined || isSystemVoiceInput(selection))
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
        renderOption={({ option, checked }) => (
          <Flex align="center" gap={8} className="min-w-0">
            {checked && <CheckIcon size={12} className="opacity-40 shrink-0" />}
            {option.value === chatboxOptionValue && option.disabled ? (
              <Stack gap={2} className="min-w-0">
                <Text size="sm" lh={1.35}>
                  {option.label}
                </Text>
                <Text size="xs" lh={1.35}>
                  {t('Requires Lite or higher plan')}
                </Text>
              </Stack>
            ) : (
              <span>{option.label}</span>
            )}
          </Flex>
        )}
        onChange={(next) => {
          if (!next) return
          if (options.find((option) => option.value === next)?.disabled) return
          setSettings({ voiceInputModel: fromValue(next) })
        }}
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
      {showsLanguageStatus && <SystemSpeechLanguageStatus status={status} />}
      <Switch
        label={t('Correct recognition errors with AI')}
        description={t(
          'Sends each transcript to the fast model, or the current chat model if none is set, to fix misheard words and punctuation.'
        )}
        checked={voiceInputCorrection}
        disabled={disabled}
        onChange={(event) => setSettings({ voiceInputCorrection: event.currentTarget.checked })}
      />
      {voiceInputCorrection && (
        <div className="flex flex-col gap-1.5">
          <Textarea
            label={t('Correction prompt')}
            value={voiceInputCorrectionPrompt ?? TRANSCRIPT_CORRECTION_INSTRUCTIONS}
            autosize
            minRows={3}
            maxRows={10}
            disabled={disabled}
            onChange={(event) => setSettings({ voiceInputCorrectionPrompt: event.currentTarget.value })}
          />
          {voiceInputCorrectionPrompt === undefined ? (
            <Text fz={12} c="chatbox-tertiary">
              {t('Default')}
            </Text>
          ) : (
            <Button
              variant="subtle"
              color="chatbox-gray"
              size="compact-xs"
              className="self-start"
              disabled={disabled}
              onClick={() => setSettings({ voiceInputCorrectionPrompt: undefined })}
            >
              {t('Reset to Default')}
            </Button>
          )}
        </div>
      )}
    </Stack>
  )
}
