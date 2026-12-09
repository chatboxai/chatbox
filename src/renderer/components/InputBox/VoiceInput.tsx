import { hasPaidChatboxAIPlan, MAX_VOICE_INPUT_SECONDS, VOICE_INPUT_LANGUAGES } from '@chatbox/core/domain/settings'
import { ActionIcon, Button, Flex, Loader, Text } from '@mantine/core'
import {
  IconAlertCircle,
  IconArrowUp,
  IconMicrophone,
  IconMicrophoneOff,
  IconPlayerStopFilled,
  IconRotateClockwise,
  IconX,
} from '@tabler/icons-react'
import { type ReactNode, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { FALLBACK_UPGRADE_URL } from '@/components/ModelSelectorV2/constants'
import { AppTooltip as Tooltip } from '@/components/ui/tooltip'
import * as dom from '@/hooks/dom'
import { cn } from '@/lib/utils'
import { navigateToSettings } from '@/modals/settings-navigation'
import platform from '@/platform'
import { useSettingsStore } from '@/stores/settingsStore'
import { ScalableIcon } from '../common/ScalableIcon'
import { openPrivacySettings, type VoiceInputController } from './useVoiceInput'

function formatSeconds(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

const chooseProvider = () => navigateToSettings('/default-models')

/** Remaining seconds from which the timer counts down in the warning color. */
const LIMIT_WARNING_SECONDS = 10
const METER_BARS = 16
const METER_SAMPLE_MS = 80

/** A rolling history of the input level, drawn on animation frames without re-rendering. */
function VoiceLevelMeter({ levelRef, silent }: { levelRef: { current: number }; silent: boolean }) {
  const barsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const history: number[] = new Array(METER_BARS).fill(0)
    let frame = 0
    let sampledAt = 0
    const draw = (time: number) => {
      frame = requestAnimationFrame(draw)
      if (time - sampledAt < METER_SAMPLE_MS) return
      sampledAt = time
      history.shift()
      history.push(levelRef.current)
      const bars = barsRef.current?.children
      if (!bars) return
      history.forEach((level, index) => {
        ;(bars[index] as HTMLElement).style.height = `${Math.max(3, Math.round(level * 20))}px`
      })
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [levelRef])
  return (
    <div ref={barsRef} aria-hidden className="flex h-5 shrink-0 items-center gap-[2px]">
      {Array.from({ length: METER_BARS }, (_, index) => (
        <span
          key={index}
          className={cn(
            'h-[3px] w-[3px] rounded-full transition-[height] duration-75',
            silent ? 'bg-chatbox-tint-tertiary' : 'bg-chatbox-tint-brand'
          )}
        />
      ))}
    </div>
  )
}

export function VoiceInputButton({ voice, disabled }: { voice: VoiceInputController; disabled: boolean }) {
  const { t } = useTranslation()
  const recording = voice.phase === 'recording'
  const busy =
    voice.phase === 'checking' ||
    voice.phase === 'transcribing' ||
    voice.phase === 'correcting' ||
    voice.phase === 'downloading'
  const label = recording ? t('Stop recording') : t('Voice input')
  const toggle = () => {
    // The voice panel takes over the composer, so the keyboard has nothing left to type into.
    if (platform.type === 'mobile') dom.blurMessageInput()
    voice.toggle()
  }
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
        onClick={toggle}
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
  const chatboxAIPaid = useSettingsStore(hasPaidChatboxAIPlan)

  switch (voice.phase) {
    case 'recording':
      return (
        <PanelShell>
          <span className="h-2 w-2 rounded-full bg-[var(--chatbox-tint-error)] animate-pulse" />
          <Text size="xs" fw={500}>
            {t('Recording')} {formatSeconds(voice.elapsed)} / {formatSeconds(MAX_VOICE_INPUT_SECONDS)}
          </Text>
          {voice.partial === undefined && <VoiceLevelMeter levelRef={voice.levelRef} silent={voice.silent} />}
          {voice.partial ? (
            <Text size="xs" className="flex-1" lineClamp={2}>
              {voice.partial}
            </Text>
          ) : (
            <Text size="xs" c="chatbox-tertiary" className="flex-1">
              {t('Click the microphone again to finish. Press Esc to cancel.')}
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
          {chatboxAIPaid && (
            <Button size="compact-xs" variant="light" color="chatbox-brand" onClick={voice.chooseChatboxAI}>
              {t('Use Chatbox AI (audio is uploaded for processing)')}
            </Button>
          )}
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
          <Text size="xs" c="chatbox-error" fw={500} className="w-full" title={error?.detail}>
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

/** Whether the mobile voice panel takes over the composer: while dictating, and for a failure it can retry. */
export function isMobileVoiceTakeover(voice: VoiceInputController) {
  return (
    voice.phase === 'recording' ||
    voice.phase === 'transcribing' ||
    voice.phase === 'correcting' ||
    (voice.phase === 'error' && !voice.error?.action)
  )
}

function PanelButton({
  label,
  tone,
  disabled,
  onClick,
  children,
}: {
  label: string
  tone: 'soft' | 'outline' | 'primary'
  disabled?: boolean
  onClick?: () => void
  children: ReactNode
}) {
  return (
    <ActionIcon
      aria-label={label}
      size={36}
      radius="xl"
      variant={tone === 'soft' ? 'light' : tone === 'outline' ? 'default' : 'filled'}
      color={tone === 'primary' ? 'chatbox-brand' : 'chatbox-secondary'}
      disabled={disabled}
      onClick={onClick}
      // 36px visible, 44px touch target.
      className="relative shrink-0 before:absolute before:-inset-1 before:content-['']"
    >
      {children}
    </ActionIcon>
  )
}

/**
 * The mobile composer while dictating: up to two lines of live text over one row of Cancel, the level meter with the
 * timer, Stop (the text stays in the draft for editing) and Send. It keeps a fixed height as the text grows.
 */
export function MobileVoiceInputPanel({
  voice,
  draft,
  hasDraft,
  onSend,
}: {
  voice: VoiceInputController
  draft: string
  hasDraft: boolean
  onSend: () => void
}) {
  const { t } = useTranslation()
  const { phase, partial, error } = voice
  const remaining = MAX_VOICE_INPUT_SECONDS - voice.elapsed
  // A cloud recording (no live text) may hold speech; live recognition has none until text arrives.
  const hasSpeech = phase !== 'error' && (phase !== 'recording' || partial !== '')

  let transcript: ReactNode
  if (phase === 'error') {
    transcript = (
      <>
        <Flex align="center" gap={4} className="min-w-0">
          <ScalableIcon icon={IconAlertCircle} size={16} className="shrink-0 text-chatbox-tint-error" />
          <Text size="sm" fw={600} c="chatbox-error" className="shrink-0">
            {t('Voice input failed')}
          </Text>
          {error?.kept && (
            <Text size="sm" c="chatbox-tertiary" truncate>
              · {t('Recognized text was kept')}
            </Text>
          )}
        </Flex>
        <Text size="xs" c="chatbox-tertiary" truncate title={error?.detail}>
          {error?.message}
        </Text>
      </>
    )
  } else if (partial) {
    transcript = <Text size="sm">{partial}</Text>
  } else if (phase === 'recording' && voice.silent) {
    transcript = (
      <Flex align="center" gap={4}>
        <ScalableIcon icon={IconMicrophoneOff} size={16} className="shrink-0 text-chatbox-tint-warning" />
        <Text size="sm">{t('No sound detected. Check your microphone.')}</Text>
      </Flex>
    )
  } else if (phase === 'recording') {
    transcript = (
      <Text size="sm" c="chatbox-tertiary">
        {partial === undefined ? t('Recording · Transcribed after you stop') : t('Listening')}
      </Text>
    )
  } else {
    transcript = (
      <div aria-hidden className="flex flex-col gap-2 py-1">
        <div className="h-2.5 w-11/12 animate-pulse rounded-full bg-chatbox-background-secondary" />
        <div className="h-2.5 w-1/2 animate-pulse rounded-full bg-chatbox-background-secondary" />
      </div>
    )
  }

  return (
    <div className="flex min-h-[86px] flex-col">
      {draft.trim() && (
        <Text
          data-testid="voice-input-draft"
          size="sm"
          c="chatbox-secondary"
          className="mb-1 max-h-[60px] overflow-y-auto whitespace-pre-wrap break-words px-1 leading-5"
        >
          {draft}
        </Text>
      )}
      {/* Anchored to the bottom, so the newest text stays visible and older lines clip at the top. */}
      <div
        role={phase === 'error' ? 'alert' : 'status'}
        aria-live="polite"
        className="flex h-10 flex-col justify-end overflow-hidden px-1 leading-5"
      >
        {transcript}
      </div>
      <Flex align="center" gap="sm" className="mt-auto h-10">
        <PanelButton
          label={phase === 'correcting' ? t('Skip correction') : phase === 'error' ? t('Dismiss') : t('Cancel')}
          tone="soft"
          onClick={voice.cancel}
        >
          <ScalableIcon icon={IconX} size={18} />
        </PanelButton>
        <Flex align="center" justify="center" gap="xs" className="min-w-0 flex-1">
          {phase === 'recording' ? (
            <>
              <VoiceLevelMeter levelRef={voice.levelRef} silent={voice.silent} />
              <Text
                size="xs"
                className="shrink-0 tabular-nums"
                c={remaining <= LIMIT_WARNING_SECONDS ? 'orange' : 'chatbox-tertiary'}
              >
                {remaining <= LIMIT_WARNING_SECONDS
                  ? t('{{time}} left', { time: formatSeconds(Math.max(0, remaining)) })
                  : formatSeconds(voice.elapsed)}
              </Text>
            </>
          ) : phase === 'transcribing' || phase === 'correcting' ? (
            <Text size="xs" c="chatbox-tertiary" truncate>
              {phase === 'correcting' ? t('Correcting transcript…') : t('Recognizing speech…')}
            </Text>
          ) : null}
        </Flex>
        {phase === 'error' ? (
          <PanelButton label={t('Retry')} tone="outline" onClick={voice.retry}>
            <ScalableIcon icon={IconRotateClockwise} size={18} />
          </PanelButton>
        ) : phase === 'recording' ? (
          <PanelButton label={t('Stop recording')} tone="outline" onClick={voice.stop}>
            <ScalableIcon icon={IconPlayerStopFilled} size={14} />
          </PanelButton>
        ) : (
          <div
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
            style={{ border: '1px solid var(--chatbox-border-primary)' }}
          >
            <Loader size={16} />
          </div>
        )}
        <PanelButton
          label={t('Send message')}
          tone="primary"
          disabled={!hasDraft && !hasSpeech}
          onClick={() => {
            // The recognized text is already in the draft; sending it closes the failure.
            if (phase === 'error') voice.cancel()
            onSend()
          }}
        >
          <ScalableIcon icon={IconArrowUp} size={18} />
        </PanelButton>
      </Flex>
    </div>
  )
}
