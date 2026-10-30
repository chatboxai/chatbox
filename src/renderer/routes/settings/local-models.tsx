import { describeSystemSpeechUnsupported, getSystemSpeechUnsupportedReason } from '@chatbox/core/domain/settings'
import { Button, Loader, Menu, Text, UnstyledButton } from '@mantine/core'
import { formatFileSize } from '@shared/utils'
import { IconCircleCheck, IconDatabase, IconMessage, IconPlus, IconRefresh } from '@tabler/icons-react'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { type ReactNode, type RefObject, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ScalableIcon } from '@/components/common/ScalableIcon'
import {
  LocationPill,
  ModelRow,
  SourceGroup,
  StatusPill,
  TypePanel,
} from '@/components/settings/local-models/LocalModelsParts'
import { OnDeviceEmbeddingSource } from '@/components/settings/local-models/OnDeviceEmbeddingSource'
import { SystemSpeechPanel } from '@/components/settings/local-models/SystemSpeechPanel'
import { SettingsPage } from '@/components/settings/SettingsLayout'
import type { LocalServiceModel } from '@/packages/local-models/client'
import { useOnDeviceEmbeddingStatus } from '@/packages/local-models/on-device-embedding'
import { formatServiceAddress, getServiceLocation, LOCAL_SERVICES } from '@/packages/local-models/services'
import {
  connectDiscoveredService,
  isServiceConfigured,
  type ServiceStatus,
  useKnowledgeBaseEmbeddingUsage,
  useLocalServiceDiscovery,
  useLocalServiceStatuses,
} from '@/packages/local-models/use-local-services'
import { toastError } from '@/packages/toast'
import { useSystemSpeechStatus } from '@/packages/voice-input/useSystemSpeechStatus'
import platform from '@/platform'
import { createEmptyWithModel } from '@/stores/session'
import { useSettingsStore } from '@/stores/settingsStore'
import { systemSpeechStatusText } from './-voiceInputSlot'

export const Route = createFileRoute('/settings/local-models')({
  component: RouteComponent,
})

export function RouteComponent() {
  const { t } = useTranslation()
  const providers = useSettingsStore((state) => state.providers) ?? {}
  const statuses = useLocalServiceStatuses(providers)
  const usage = useKnowledgeBaseEmbeddingUsage()
  const chatPanelRef = useRef<HTMLElement>(null)
  const embeddingPanelRef = useRef<HTMLElement>(null)
  const speechPanelRef = useRef<HTMLElement>(null)

  return (
    <SettingsPage
      title={t('Local Models')}
      description={t(
        'Run chat, knowledge search and search ranking on this device or your own server without using Chatbox AI points.'
      )}
    >
      <Overview
        statuses={statuses}
        chatPanelRef={chatPanelRef}
        embeddingPanelRef={embeddingPanelRef}
        speechPanelRef={speechPanelRef}
      />
      <ChatModelsPanel statuses={statuses} panelRef={chatPanelRef} />
      <EmbeddingPanel statuses={statuses} usage={usage} panelRef={embeddingPanelRef} />
      <SystemSpeechPanel panelRef={speechPanelRef} />
      <LaterPanel />
    </SettingsPage>
  )
}

function countModels(statuses: ServiceStatus[], kind: LocalServiceModel['kind']) {
  return statuses.reduce(
    (total, { snapshot }) =>
      total + (snapshot?.status === 'connected' ? snapshot.models.filter((model) => model.kind === kind).length : 0),
    0
  )
}

function Overview({
  statuses,
  chatPanelRef,
  embeddingPanelRef,
  speechPanelRef,
}: {
  statuses: ServiceStatus[]
  chatPanelRef: RefObject<HTMLElement>
  embeddingPanelRef: RefObject<HTMLElement>
  speechPanelRef: RefObject<HTMLElement>
}) {
  const { t } = useTranslation()
  const voiceInputLanguage = useSettingsStore((state) => state.voiceInputLanguage)
  const { data: speechStatus } = useSystemSpeechStatus(voiceInputLanguage)
  const speechAvailable = speechStatus?.available && speechStatus.localeSupported
  const speechUnsupportedReason = speechStatus && getSystemSpeechUnsupportedReason(speechStatus)
  const { data: onDeviceEmbeddingStatus } = useOnDeviceEmbeddingStatus()
  const chatCount = countModels(statuses, 'chat')
  const embeddingCount = countModels(statuses, 'embedding') + (onDeviceEmbeddingStatus?.installed ? 1 : 0)
  const anyConnected = statuses.some(({ snapshot }) => snapshot?.status === 'connected')
  const anyChecking = statuses.some(({ snapshot, isChecking }) => !snapshot && isChecking)

  const chatPill = !statuses.length ? (
    <StatusPill tone="neutral">{t('Not connected')}</StatusPill>
  ) : anyConnected ? (
    <StatusPill tone="success">{t('Connected')}</StatusPill>
  ) : anyChecking ? (
    <StatusPill tone="brand">{t('Checking')}</StatusPill>
  ) : (
    <StatusPill tone="error">{t("Can't connect")}</StatusPill>
  )

  const tiles: Array<{
    key: string
    name: string
    summary: string
    pill: ReactNode
    target?: RefObject<HTMLElement>
  }> = [
    {
      key: 'chat',
      name: t('Chat models'),
      summary: statuses.length
        ? t('{{services}} services · {{models}} models', { services: statuses.length, models: chatCount })
        : '—',
      pill: chatPill,
      target: chatPanelRef,
    },
    {
      key: 'embedding',
      name: t('Knowledge search'),
      summary: embeddingCount ? t('{{count}} models', { count: embeddingCount }) : '—',
      pill: embeddingCount ? (
        <StatusPill tone="success">{t('Available')}</StatusPill>
      ) : (
        <StatusPill tone="neutral">{t('Not set')}</StatusPill>
      ),
      target: embeddingPanelRef,
    },
    {
      key: 'asr',
      name: t('Speech recognition'),
      summary: speechUnsupportedReason
        ? describeSystemSpeechUnsupported(speechUnsupportedReason, t)
        : (speechStatus?.locale ?? '—'),
      pill: (
        <StatusPill tone={speechAvailable ? (speechStatus.assetsInstalled ? 'success' : 'warning') : 'neutral'}>
          {speechUnsupportedReason
            ? t('Unavailable')
            : speechStatus && !speechStatus.assetsInstalled
              ? t('Needs download')
              : systemSpeechStatusText(speechStatus, t)}
        </StatusPill>
      ),
      // Same condition as SystemSpeechPanel rendering, so the tile only links to a panel that is on the page.
      target:
        platform.systemSpeech?.kind === 'file' && speechStatus?.unsupportedReason !== 'platform'
          ? speechPanelRef
          : undefined,
    },
    {
      key: 'ocr',
      name: t('Image text recognition'),
      summary: '—',
      pill: <StatusPill tone="neutral">{t('Coming later')}</StatusPill>,
    },
  ]

  return (
    <nav
      aria-label={String(t('Overview'))}
      className="grid grid-cols-2 sm:grid-cols-4 border border-solid border-chatbox-border-primary rounded-2xl overflow-hidden bg-chatbox-background-primary"
    >
      {tiles.map((tile) => {
        const content = (
          <>
            <Text span fz={13} fw={600} c={tile.target ? undefined : 'chatbox-tertiary'}>
              {tile.name}
            </Text>
            <Text span fz={12} lh="18px" c="chatbox-secondary" className="break-words">
              {tile.summary}
            </Text>
            <span className="self-start">{tile.pill}</span>
          </>
        )
        const className =
          'flex flex-col gap-1 px-3.5 py-3 min-w-0 shadow-[inset_-1px_-1px_0_var(--chatbox-border-primary)]'
        return tile.target ? (
          <UnstyledButton
            key={tile.key}
            className={className}
            onClick={() => tile.target?.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
          >
            {content}
          </UnstyledButton>
        ) : (
          <div key={tile.key} className={className}>
            {content}
          </div>
        )
      })}
    </nav>
  )
}

function ConnectServiceMenu() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  return (
    <Menu position="bottom-end" withinPortal={false}>
      <Menu.Target>
        <Button
          variant="default"
          size="compact-sm"
          leftSection={<ScalableIcon icon={IconPlus} size={14} />}
          className="shrink-0"
        >
          {t('Connect service')}
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        {LOCAL_SERVICES.map((service) => (
          <Menu.Item
            key={service.providerId}
            onClick={() =>
              navigate({ to: '/settings/provider/$providerId', params: { providerId: service.providerId } })
            }
          >
            {service.name}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  )
}

function DiscoveryStatus({ statuses }: { statuses: ServiceStatus[] }) {
  const { t, i18n } = useTranslation()
  const providers = useSettingsStore((state) => state.providers) ?? {}
  const { state, recheck, run } = useLocalServiceDiscovery(providers)
  const [ignored, setIgnored] = useState<{ run: number; ids: string[] }>({ run: 0, ids: [] })
  const [connecting, setConnecting] = useState<string | null>(null)
  const ignoredIds = ignored.run === run ? ignored.ids : []

  if (!state || state.phase === 'checking') {
    const checking = state && LOCAL_SERVICES.find((service) => service.providerId === state.checkingProviderId)
    return (
      <div
        role="status"
        className="flex items-center gap-2 px-3 py-2 rounded-lg bg-chatbox-background-gray-secondary text-xs leading-[18px] text-chatbox-tint-secondary"
      >
        <Loader size={12} />
        <span className="flex-1 min-w-0">
          {checking
            ? t('Checking for local services… Checking {{name}} ({{address}})', {
                name: checking.name,
                address: formatServiceAddress(checking.defaultApiHost),
              })
            : t('Checking for local services…')}
        </span>
      </div>
    )
  }

  // A service connected from this card (or elsewhere) stops being offered.
  const found = state.found.filter(
    ({ service }) => !ignoredIds.includes(service.providerId) && !isServiceConfigured(providers[service.providerId])
  )
  const connectedNames = statuses
    .filter(({ snapshot }) => snapshot?.status === 'connected')
    .map(({ service }) => service.name)

  return (
    <>
      {found.map(({ service, modelCount }) => (
        <div
          key={service.providerId}
          className="flex flex-wrap items-center gap-2.5 px-3.5 py-3 rounded-xl border border-solid border-chatbox-tint-brand bg-chatbox-background-primary"
        >
          <div className="flex flex-col flex-1 min-w-[180px]">
            <Text span fz={14} fw={600}>
              {t('Found {{name}} running on this device', { name: service.name })}
            </Text>
            <Text span fz={12} c="chatbox-tertiary">
              {formatServiceAddress(service.defaultApiHost)} · {t('{{count}} models', { count: modelCount })}
            </Text>
          </div>
          <Button
            variant="default"
            size="compact-sm"
            onClick={() => setIgnored({ run, ids: [...ignoredIds, service.providerId] })}
          >
            {t('Ignore')}
          </Button>
          <Button
            size="compact-sm"
            loading={connecting === service.providerId}
            onClick={async () => {
              setConnecting(service.providerId)
              try {
                const snapshot = await connectDiscoveredService(service)
                if (snapshot.status !== 'connected') {
                  toastError(t("Can't connect to {{name}}. Make sure it's running.", { name: service.name }))
                }
              } finally {
                setConnecting(null)
              }
            }}
          >
            {t('Connect')}
          </Button>
        </div>
      ))}
      <div
        role="status"
        className="flex items-center gap-2 px-3 py-2 rounded-lg bg-chatbox-background-gray-secondary text-xs leading-[18px] text-chatbox-tint-secondary"
      >
        {statuses.length || found.length ? (
          <ScalableIcon icon={IconCircleCheck} size={14} className="text-chatbox-tint-success shrink-0" />
        ) : null}
        <span className="flex-1 min-w-0">
          {statuses.length || found.length
            ? connectedNames.length
              ? t('Checked local services: {{names}} connected, no other services found', {
                  names: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(connectedNames),
                })
              : t('Checked local services: no other services found')
            : t(
                'No Ollama or LM Studio found on this device. You can connect a service on this device or your network manually.'
              )}
        </span>
        <UnstyledButton className="text-xs text-chatbox-tint-brand whitespace-nowrap" onClick={recheck}>
          {t('Check again')}
        </UnstyledButton>
      </div>
    </>
  )
}

function ProviderSettingsLink({ providerId }: { providerId: string }) {
  const { t } = useTranslation()
  return (
    <Link
      to="/settings/provider/$providerId"
      params={{ providerId }}
      className="text-xs text-chatbox-tint-brand no-underline whitespace-nowrap"
    >
      {t('Provider settings →')}
    </Link>
  )
}

function ServiceStateBadges({ status }: { status: ServiceStatus }) {
  const { t } = useTranslation()
  const { snapshot, isChecking, apiHost } = status
  return (
    <>
      <LocationPill location={getServiceLocation(apiHost)} />
      {!snapshot && isChecking ? (
        <StatusPill tone="brand">{t('Checking')}</StatusPill>
      ) : snapshot?.status === 'connected' ? (
        <StatusPill tone="success">{t('Connected')}</StatusPill>
      ) : snapshot ? (
        <StatusPill tone="error">{t("Can't connect")}</StatusPill>
      ) : null}
    </>
  )
}

function modelMeta(model: LocalServiceModel, labels: { sizeUnknown: string; loadStateUnknown: string }) {
  const parts = [model.sizeBytes ? formatFileSize(model.sizeBytes) : labels.sizeUnknown]
  if (model.loaded === undefined) parts.push(labels.loadStateUnknown)
  return parts.join(' · ')
}

function ChatModelsPanel({ statuses, panelRef }: { statuses: ServiceStatus[]; panelRef: RefObject<HTMLElement> }) {
  const { t } = useTranslation()
  const [creating, setCreating] = useState<string | null>(null)

  const startChat = async (providerId: string, modelId: string) => {
    const key = `${providerId}:${modelId}`
    setCreating(key)
    try {
      await createEmptyWithModel(providerId, modelId)
    } catch (error) {
      toastError(error instanceof Error ? error.message : String(error))
    } finally {
      setCreating(null)
    }
  }

  return (
    <TypePanel
      panelRef={panelRef}
      icon={IconMessage}
      title={t('Chat models')}
      description={t(
        'Models from your connected Ollama and LM Studio. The service manages model files and inference; the connection settings are shared with Model Provider.'
      )}
      action={<ConnectServiceMenu />}
    >
      <DiscoveryStatus statuses={statuses} />
      {statuses.map((status) => {
        const { service, snapshot, apiHost, refresh, isChecking } = status
        const chatModels = snapshot?.status === 'connected' ? snapshot.models.filter((m) => m.kind === 'chat') : []
        const meta =
          snapshot?.status === 'connected'
            ? `${formatServiceAddress(apiHost)} · ${t('{{count}} models', { count: chatModels.length })}`
            : snapshot
              ? `${formatServiceAddress(apiHost)} · ${t('Model count unknown')}`
              : formatServiceAddress(apiHost)
        return (
          <SourceGroup
            key={service.providerId}
            name={service.name}
            badges={<ServiceStateBadges status={status} />}
            meta={meta}
            actions={
              <>
                {snapshot?.status === 'unreachable' ? (
                  <Button variant="default" size="compact-xs" loading={isChecking} onClick={refresh}>
                    {t('Reconnect')}
                  </Button>
                ) : (
                  <Button
                    variant="default"
                    size="compact-xs"
                    px={6}
                    loading={isChecking && !!snapshot}
                    aria-label={t('Refresh {{name}} model list', { name: service.name })}
                    onClick={refresh}
                  >
                    <ScalableIcon icon={IconRefresh} size={13} />
                  </Button>
                )}
                <ProviderSettingsLink providerId={service.providerId} />
              </>
            }
          >
            {snapshot?.status === 'unreachable' && (
              <div className="m-3 mt-0 px-2.5 py-2 rounded-lg bg-chatbox-background-error-secondary text-xs leading-[18px]">
                {t('Disconnected. Your settings are kept. Make sure {{name}} is running.', { name: service.name })}
              </div>
            )}
            {snapshot?.status === 'connected' && !chatModels.length && (
              <Text
                fz={13}
                c="chatbox-secondary"
                className="px-3 py-3 border-0 border-t border-solid border-chatbox-border-primary"
              >
                {t("This service doesn't have any chat models yet. Download one in {{name}}, then refresh.", {
                  name: service.name,
                })}
              </Text>
            )}
            {chatModels.map((model) => (
              <ModelRow
                key={model.modelId}
                name={model.modelId}
                badges={model.loaded ? <StatusPill tone="brand">{t('Loaded')}</StatusPill> : null}
                meta={modelMeta(model, { sizeUnknown: t('Size unknown'), loadStateUnknown: t('Load state unknown') })}
                action={
                  <Button
                    variant="light"
                    size="compact-sm"
                    loading={creating === `${service.providerId}:${model.modelId}`}
                    onClick={() => startChat(service.providerId, model.modelId)}
                  >
                    {t('New chat')}
                  </Button>
                }
              />
            ))}
          </SourceGroup>
        )
      })}
      <div className="flex flex-wrap items-center gap-1.5 px-3 py-2 rounded-xl border border-dashed border-chatbox-border-primary">
        <Text span fz={12} c="chatbox-tertiary">
          {t('Source')}
        </Text>
        <Text span fz={13} fw={600} c="chatbox-secondary">
          {t('Downloaded by Chatbox')}
        </Text>
        <StatusPill tone="neutral">{t('Coming later')}</StatusPill>
        <Text span fz={12} c="chatbox-tertiary">
          {t('Download and run chat models directly in Chatbox')}
        </Text>
      </div>
    </TypePanel>
  )
}

function EmbeddingPanel({
  statuses,
  usage,
  panelRef,
}: {
  statuses: ServiceStatus[]
  usage: Map<string, number>
  panelRef: RefObject<HTMLElement>
}) {
  const { t } = useTranslation()
  const sources = statuses
    .map((status) => ({
      status,
      models:
        status.snapshot?.status === 'connected' ? status.snapshot.models.filter((m) => m.kind === 'embedding') : [],
    }))
    .filter(({ models }) => models.length > 0)

  return (
    <TypePanel
      panelRef={panelRef}
      icon={IconDatabase}
      title={t('Knowledge search (Embedding)')}
      description={t('Each knowledge base uses its own model; changing the model requires rebuilding the index.')}
    >
      <OnDeviceEmbeddingSource usage={usage} />
      {sources.length ? (
        sources.map(({ status, models }) => (
          <SourceGroup
            key={status.service.providerId}
            name={status.service.name}
            badges={<LocationPill location={getServiceLocation(status.apiHost)} />}
            actions={<ProviderSettingsLink providerId={status.service.providerId} />}
          >
            {models.map((model) => {
              const count = usage.get(`${status.service.providerId}:${model.modelId}`) ?? 0
              return (
                <ModelRow
                  key={model.modelId}
                  name={model.modelId}
                  badges={count ? <StatusPill tone="success">{t('In use')}</StatusPill> : null}
                  meta={[
                    model.sizeBytes ? formatFileSize(model.sizeBytes) : t('Size unknown'),
                    count ? t('Used by {{count}} knowledge bases', { count }) : t('Not used'),
                  ].join(' · ')}
                />
              )
            })}
          </SourceGroup>
        ))
      ) : (
        <Text fz={13} c="chatbox-secondary" className="px-1">
          {t(
            'Embedding models from connected Ollama and LM Studio appear here, and you can choose them for knowledge bases.'
          )}
        </Text>
      )}
      <Text fz={12} lh="18px" c="chatbox-tertiary" className="px-0.5">
        {t(
          "Ollama and LM Studio download and delete their own models. If the service isn't running, knowledge bases that use its models ask you to open it first."
        )}
      </Text>
    </TypePanel>
  )
}

function LaterPanel() {
  const { t } = useTranslation()
  const titleId = useId()
  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col gap-1.5 px-4 py-3.5 rounded-2xl border border-dashed border-chatbox-border-primary"
    >
      <Text id={titleId} component="h3" m={0} fz={14} fw={600} c="chatbox-secondary">
        {t('Coming later')}
      </Text>
      {[t('Image text recognition (OCR): read text in images and scanned pages')].map((label) => (
        <div key={label} className="flex items-center gap-2.5">
          <Text span fz={13} c="chatbox-secondary" className="flex-1 min-w-0">
            {label}
          </Text>
          <StatusPill tone="neutral">{t('Coming later')}</StatusPill>
        </div>
      ))}
    </section>
  )
}
