import { MAX_VOICE_INPUT_SECONDS, VOICE_INPUT_LANGUAGES } from '@chatbox/core/domain/settings'
import { ActionIcon, Button, Flex, Loader, Text } from '@mantine/core'
import { IconMicrophone, IconPlayerStopFilled } from '@tabler/icons-react'
import { useTranslation } from 'react-i18next'
import { FALLBACK_UPGRADE_URL } from '@/components/ModelSelectorV2/constants'
import { AppTooltip as Tooltip } from '@/components/ui/tooltip'
import { navigateToSettings } from '@/modals/settings-navigation'
import platform from '@/platform'
import { ScalableIcon } from '../common/ScalableIcon'
import { openPrivacySettings, type VoiceInputController } from './useVoiceInput'

function formatSeconds(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

const chooseProvider = () => navigateToSettings('/default-models')

export function VoiceInputButton({ voice, disabled }: { voice: VoiceInputController; disabled: boolean }) {
  const { t } = useTranslation()
  const recording = voice.phase === 'recording'
  const busy =
    voice.phase === 'checking' ||
    voice.phase === 'transcribing' ||
    voice.phase === 'correcting' ||
    voice.phase === 'downloading'
  const label = recording ? t('Stop recording') : t('Voice input')
  return (
    <Tooltip label={label} withArrow>
      <ActionIcon
        aria-label={label}
        aria-pressed={recording}
        size={32}
        radius="xl"
        variant={recording ? 'filled' : 'subtle'}
        color={recording ? 'chatbox-error' : 'chatbox-secondary'}
        disabled={disabled || busy}
        onClick={voice.toggle}
        className="shrink-0 mb-1"
      >
        {busy ? (
          <Loader size={16} />
        ) : (
          <ScalableIcon icon={recording ? IconPlayerStopFilled : IconMicrophone} size={recording ? 16 : 18} />
        )}
      </ActionIcon>
    </Tooltip>
  )
}

function PanelShell({ children, tone = 'default' }: { children: React.ReactNode; tone?: 'default' | 'error' }) {
  return (
    <Flex
      role={tone === 'error' ? 'alert' : 'status'}
      aria-live="polite"
      align="center"
      gap="xs"
      wrap="wrap"
      className="rounded-md px-2 py-1"
      style={{
        border: '1px solid var(--chatbox-border-primary)',
        background:
          tone === 'error' ? 'var(--chatbox-background-error-secondary)' : 'var(--chatbox-background-secondary)',
      }}
    >
      {children}
    </Flex>
  )
}

/** Status line above the input for recording, recognition, setup choices and errors. */
export function VoiceInputPanel({ voice }: { voice: VoiceInputController }) {
  const { t } = useTranslation()

  switch (voice.phase) {
    case 'recording':
      return (
        <PanelShell>
          <span className="h-2 w-2 rounded-full bg-[var(--chatbox-tint-error)] animate-pulse" />
          <Text size="xs" fw={500}>
            {t('Recording')} {formatSeconds(voice.elapsed)} / {formatSeconds(MAX_VOICE_INPUT_SECONDS)}
          </Text>
          {voice.partial === undefined && (
            <div className="h-1 w-16 rounded-full bg-chatbox-background-tertiary overflow-hidden">
              <div
                className="h-full bg-[var(--chatbox-tint-error)] transition-[width] duration-100"
                style={{ width: `${Math.round(voice.level * 100)}%` }}
              />
            </div>
          )}
          {voice.partial ? (
            <Text size="xs" className="flex-1" lineClamp={2}>
              {voice.partial}
            </Text>
          ) : (
            <Text size="xs" c="chatbox-tertiary" className="flex-1">
              {platform.type === 'mobile'
                ? t('Tap the microphone again to finish.')
                : t('Click the microphone again to finish. Press Esc to cancel.')}
            </Text>
          )}
          <Button variant="subtle" size="compact-xs" color="chatbox-secondary" onClick={voice.cancel}>
            {t('Cancel')}
          </Button>
        </PanelShell>
      )
    case 'transcribing':
    case 'correcting':
      return (
        <PanelShell>
          <Loader size={12} />
          <Text size="xs" className="flex-1">
            {voice.phase === 'correcting' ? t('Correcting transcript…') : t('Recognizing speech…')}
          </Text>
          <Button variant="subtle" size="compact-xs" color="chatbox-secondary" onClick={voice.cancel}>
            {voice.phase === 'correcting' ? t('Skip correction') : t('Cancel')}
          </Button>
        </PanelShell>
      )
    case 'choose-engine':
      return (
        <PanelShell>
          <Text size="xs" fw={500} className="w-full">
            {voice.missingLanguage
              ? t('On-device speech recognition does not support {{language}} on this device.', {
                  language: voice.missingLanguage,
                })
              : t('This device does not support on-device speech recognition.')}
          </Text>
          <Button size="compact-xs" variant="light" color="chatbox-brand" onClick={voice.chooseChatboxAI}>
            {t('Use Chatbox AI (audio is uploaded for processing)')}
          </Button>
          <Button size="compact-xs" variant="default" onClick={chooseProvider}>
            {t('Choose another provider…')}
          </Button>
          <Button size="compact-xs" variant="subtle" color="chatbox-secondary" onClick={voice.cancel}>
            {t('Cancel')}
          </Button>
        </PanelShell>
      )
    case 'needs-assets': {
      const language =
        VOICE_INPUT_LANGUAGES.find((item) => item.value === voice.assetsLocale)?.label || voice.assetsLocale || ''
      return (
        <PanelShell>
          <Text size="xs" className="w-full">
            {voice.assetsEngine === 'qwen3-asr'
              ? t('Voice input needs a one-time download of the Qwen3-ASR model (940 MB).')
              : t('Speech recognition for {{language}} needs a one-time download managed by the system.', { language })}
          </Text>
          <Button size="compact-xs" variant="light" color="chatbox-brand" onClick={() => void voice.downloadAssets()}>
            {t('Download')}
          </Button>
          <Button size="compact-xs" variant="subtle" color="chatbox-secondary" onClick={voice.cancel}>
            {t('Cancel')}
          </Button>
        </PanelShell>
      )
    }
    case 'downloading':
      return (
        <PanelShell>
          <Loader size={12} />
          <Text size="xs" className="flex-1">
            {t('Downloading speech recognition resources… {{percent}}%', {
              percent: Math.round(voice.downloadProgress * 100),
            })}
          </Text>
          <Button variant="subtle" size="compact-xs" color="chatbox-secondary" onClick={voice.cancel}>
            {t('Cancel')}
          </Button>
        </PanelShell>
      )
    case 'error': {
      const error = voice.error
      return (
        <PanelShell tone="error">
          <Text size="xs" c="chatbox-error" fw={500} className="w-full">
            {error?.message}
          </Text>
          {(error?.action === 'microphone-settings' || error?.action === 'speech-settings') && (
            <Button
              size="compact-xs"
              variant="default"
              onClick={() => openPrivacySettings(error.action as 'microphone-settings' | 'speech-settings')}
            >
              {t('Open System Settings')}
            </Button>
          )}
          {error?.action === 'chatbox-plan' && (
            <Button
              size="compact-xs"
              variant="light"
              color="chatbox-brand"
              onClick={() => void platform.openLink(FALLBACK_UPGRADE_URL)}
            >
              {t('Upgrade')}
            </Button>
          )}
          {(error?.action === 'chatbox-plan' || error?.action === 'choose-engine') && (
            <Button size="compact-xs" variant="default" onClick={chooseProvider}>
              {t('Change provider')}
            </Button>
          )}
          {error?.action !== 'chatbox-plan' && (
            <Button size="compact-xs" variant="default" onClick={voice.retry}>
              {t('Retry')}
            </Button>
          )}
          <Button size="compact-xs" variant="subtle" color="chatbox-secondary" onClick={voice.cancel}>
            {t('Dismiss')}
          </Button>
        </PanelShell>
      )
    }
    default:
      return null
  }
}
