import {
  describeSystemSpeechUnsupported,
  getSystemSpeechUnsupportedReason,
  isSystemVoiceInput,
  resolveVoiceInputLanguage,
  SYSTEM_VOICE_INPUT,
  VOICE_INPUT_LANGUAGES,
} from '@chatbox/core/domain/settings'
import { Button, Text } from '@mantine/core'
import { IconMicrophone } from '@tabler/icons-react'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { type Ref, useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { SYSTEM_SPEECH_STATUS_KEY, useSystemSpeechStatus } from '@/packages/voice-input/useSystemSpeechStatus'
import platform from '@/platform'
import { systemSpeechDownloadText } from '@/routes/settings/-voiceInputSlot'
import { useSettingsStore } from '@/stores/settingsStore'
import { LocationPill, ModelRow, SourceGroup, StatusPill, TypePanel } from './LocalModelsParts'

const ENGINE_NAMES = {
  'speech-transcriber': 'SpeechTranscriber',
  'sf-speech-recognizer': 'SFSpeechRecognizer',
  'android-speech-recognizer': 'Android SpeechRecognizer',
  'qwen3-asr': 'Qwen3-ASR 0.6B',
} as const

/**
 * Desktop on-device speech recognition used by voice input (macOS system recognition, Qwen3-ASR on Windows): status,
 * downloads and default selection. Platforms without a recognizer only show the reason in the overview.
 */
export function SystemSpeechPanel({ panelRef }: { panelRef?: Ref<HTMLElement> }) {
  if (platform.systemSpeech?.kind !== 'file') return null
  return <SystemSpeechPanelContent panelRef={panelRef} />
}

function SystemSpeechPanelContent({ panelRef }: { panelRef?: Ref<HTMLElement> }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const voiceInputModel = useSettingsStore((state) => state.voiceInputModel)
  const language = useSettingsStore((state) => resolveVoiceInputLanguage(state.voiceInputLanguage, state.language))
  const setSettings = useSettingsStore((state) => state.setSettings)
  const { data: status, isFetchedAfterMount } = useSystemSpeechStatus(language)
  const [progress, setProgress] = useState<number>()
  const [error, setError] = useState<string>()

  const usable = Boolean(status?.available && status.localeSupported)
  const reason = status && getSystemSpeechUnsupportedReason(status)
  const qwen = status?.engine === 'qwen3-asr'
  const isDefault = isSystemVoiceInput(voiceInputModel) || (!voiceInputModel && usable)
  const languageLabel =
    VOICE_INPUT_LANGUAGES.find((item) => item.value === (language ?? status?.locale))?.label ??
    status?.locale ??
    t('Follow Chatbox language')

  const download = useCallback(
    async (from = 0) => {
      setError(undefined)
      setProgress(from)
      try {
        await platform.systemSpeech?.prepare?.(language, setProgress)
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
      } finally {
        await queryClient.invalidateQueries({ queryKey: [SYSTEM_SPEECH_STATUS_KEY] })
        setProgress(undefined)
      }
    },
    [language, queryClient]
  )

  // A download keeps running in the main process after this page closes, so reopening it checks for one and follows
  // its progress; preparing again joins that download. Only a status fetched after opening tells whether it still runs.
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: [SYSTEM_SPEECH_STATUS_KEY] })
  }, [queryClient])
  const runningDownload = isFetchedAfterMount && progress === undefined ? status?.downloadProgress : undefined
  useEffect(() => {
    if (runningDownload !== undefined) void download(runningDownload)
  }, [runningDownload, download])

  const pill = !status ? null : !usable ? (
    <StatusPill tone="neutral">{t('Unavailable')}</StatusPill>
  ) : !status.assetsInstalled ? (
    <StatusPill tone="warning">{systemSpeechDownloadText(status, t)}</StatusPill>
  ) : (
    <StatusPill tone="success">{t('Available')}</StatusPill>
  )

  // Choosing the on-device recognizer doesn't wait for its download, so voice input can be switched back any time.
  const action = (
    <>
      {progress !== undefined ? (
        <Text span fz={12} c="chatbox-secondary">
          {t('Downloading… {{percent}}%', { percent: Math.round(progress * 100) })}
        </Text>
      ) : usable && !status?.assetsInstalled ? (
        <Button size="compact-sm" variant="light" onClick={() => void download()}>
          {t('Download')}
        </Button>
      ) : null}
      {usable && !isDefault && (
        <Button
          size="compact-sm"
          variant="default"
          onClick={() => setSettings({ voiceInputModel: SYSTEM_VOICE_INPUT })}
        >
          {t('Set as voice input default')}
        </Button>
      )}
    </>
  )

  if (status?.unsupportedReason === 'platform') return null

  return (
    <TypePanel
      panelRef={panelRef}
      icon={IconMicrophone}
      title={t('Speech recognition')}
      description={
        qwen
          ? t(
              'Voice input uses Qwen3-ASR, which Chatbox downloads and runs on this computer. Audio stays on this device.'
            )
          : t('Voice input uses the speech recognition built into macOS. Audio stays on this Mac.')
      }
    >
      <SourceGroup name={qwen ? t('Downloaded by Chatbox') : 'macOS'} badges={<LocationPill location="local" />}>
        <ModelRow
          name={status?.engine ? ENGINE_NAMES[status.engine] : t('System speech recognition')}
          badges={
            <>
              {pill}
              {usable && isDefault && <StatusPill tone="brand">{t('Voice input default')}</StatusPill>}
            </>
          }
          meta={
            error ||
            (reason
              ? describeSystemSpeechUnsupported(reason, t)
              : qwen
                ? `${languageLabel} · ${t('Recognizes about 30 languages and detects the spoken one automatically.')}`
                : `${languageLabel} · ${t('Language resources are downloaded and managed by the system.')}`)
          }
          action={action}
        />
      </SourceGroup>
      <Text fz={12} lh="18px" c="chatbox-tertiary" className="px-0.5">
        {t('Voice input can also use a cloud speech model.')}{' '}
        <Link to="/settings/default-models" hash="voice-input" className="!text-chatbox-tint-brand no-underline">
          {t('Change in Default Models')}
        </Link>
      </Text>
    </TypePanel>
  )
}
