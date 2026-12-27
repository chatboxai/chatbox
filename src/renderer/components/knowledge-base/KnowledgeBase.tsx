import { Alert, Button, Flex, Group, Pill, Progress, Stack, Text } from '@mantine/core'
import { SystemProviders } from '@shared/defaults'
import { supportsModelVision } from '@shared/models/capabilities'
import { ON_DEVICE_EMBEDDING_MODEL, ON_DEVICE_PROVIDER_ID } from '@shared/on-device-embedding'
import type {
  KnowledgeBase,
  KnowledgeBaseRebuildEstimate,
  KnowledgeBaseRebuildMode,
  KnowledgeBaseRebuildState,
  ProviderModelInfo,
} from '@shared/types'
import type { DocumentParserConfig, DocumentParserType } from '@shared/types/settings'
import { parseKnowledgeBaseModelString } from '@shared/utils/knowledge-base-model-parser'
import { IconAlertTriangle, IconCheck, IconInfoCircle, IconLogin, IconPlus } from '@tabler/icons-react'
import type React from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Modal } from '@/components/layout/Overlay'
import { SettingsListItem, SettingsPage, SettingsSection } from '@/components/settings/SettingsLayout'
import { AppTooltip as Tooltip } from '@/components/ui/tooltip'
import { useKnowledgeBaseFilesActions } from '@/hooks/knowledge-base'
import { useProviders } from '@/hooks/useProviders'
import { navigateToSettings } from '@/modals/settings-navigation'
import {
  isOnDeviceModelString,
  onDeviceEmbeddingOptionGroups,
  useOnDeviceEmbeddingStatus,
} from '@/packages/local-models/on-device-embedding'
import { getLocalService, getServiceLocation } from '@/packages/local-models/services'
import * as remote from '@/packages/remote'
import { toastError } from '@/packages/toast'
import platform from '@/platform'
import { useAuthInfoStore } from '@/stores/authInfoStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { uiStore } from '@/stores/uiStore'
import { trackEvent } from '@/utils/track'
import { ScalableIcon } from '../common/ScalableIcon'
import KnowledgeBaseDocuments from './KnowledgeBaseDocuments'
import {
  DocumentParserDisplay,
  DocumentParserSelector,
  KnowledgeBaseChatboxAIInfo,
  KnowledgeBaseFormActions,
  KnowledgeBaseModelSelectors,
  KnowledgeBaseNameInput,
  KnowledgeBaseProviderModeSelect,
} from './KnowledgeBaseForm'
import { ServiceModelNotice } from './ServiceModelNotice'

interface ModelPillProps {
  modelValue: string | null | undefined
  formatModelName: (model: string) => string
  isProviderAvailable: (model: string) => boolean
  type: 'embedding' | 'rerank' | 'vision'
  t: (key: string) => string
  unavailableTooltip?: string
  onUnavailableClick?: () => void
}

const ModelPill: React.FC<ModelPillProps> = ({
  modelValue,
  formatModelName,
  isProviderAvailable,
  type,
  t,
  unavailableTooltip,
  onUnavailableClick,
}) => {
  const isEmbedding = type === 'embedding'
  const hasModel = !!modelValue
  const modelUnavailable = useMemo(
    () => !hasModel || !isProviderAvailable(modelValue),
    [hasModel, isProviderAvailable, modelValue]
  )
  const getColor = () => {
    if (!hasModel) return 'dimmed'
    if (modelUnavailable) return 'red'
    return ''
  }

  const getIcon = () => {
    if (!hasModel || isProviderAvailable(modelValue)) return null
    const icon = (
      <ScalableIcon
        icon={IconAlertTriangle}
        size={12}
        color="red"
        title={unavailableTooltip || t('Provider unavailable')}
      />
    )
    if (onUnavailableClick) {
      return (
        <Tooltip label={unavailableTooltip || t('Provider unavailable')} withArrow multiline maw={200} position="top">
          <span style={{ cursor: 'pointer' }} onClick={onUnavailableClick}>
            {icon}
          </span>
        </Tooltip>
      )
    }
    return icon
  }

  const maxWidth = isEmbedding ? 200 : 150

  const modelText = useMemo(
    () => (hasModel ? formatModelName(modelValue) : t('None')),
    [hasModel, modelValue, formatModelName, t]
  )

  return (
    <Pill style={{ display: 'flex', alignItems: 'center' }}>
      <Flex align="center" gap="xs" maw={maxWidth} h={'100%'}>
        <Text
          c={getColor()}
          size="xs"
          title={modelText}
          style={{
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            flex: 1,
          }}
        >
          {modelText}
        </Text>
        {getIcon()}
      </Flex>
    </Pill>
  )
}

const KnowledgeBasePage: React.FC = () => {
  const { t } = useTranslation()
  const [kbList, setKbList] = useState<KnowledgeBase[]>([])
  const [newKbName, setNewKbName] = useState('')
  const [showCreate, setShowCreate] = useState(false)
  const [creatingKb, setCreatingKb] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const licenseKey = useSettingsStore((state) => state.licenseKey)
  const customProviders = useSettingsStore((state) => state.customProviders)
  const accessToken = useAuthInfoStore((state) => state.accessToken)
  const refreshToken = useAuthInfoStore((state) => state.refreshToken)
  const isLoggedIn = !!(accessToken && refreshToken)

  const [newEmbeddingModel, setNewEmbeddingModel] = useState<string | null>(null)
  const [newRerankModel, setNewRerankModel] = useState<string | null>(null)
  const [newVisionModel, setNewVisionModel] = useState<string | null>(null)
  const [newDocumentParser, setNewDocumentParser] = useState<DocumentParserConfig>({ type: 'local' })
  const [editKb, setEditKb] = useState<(Partial<KnowledgeBase> & { id: number }) | null>(null)
  const [editEmbeddingModel, setEditEmbeddingModel] = useState<string | null>(null)
  const [editOriginalEmbeddingModel, setEditOriginalEmbeddingModel] = useState<string | null>(null)
  const [editRerankModel, setEditRerankModel] = useState<string | null>(null)
  const [editVisionModel, setEditVisionModel] = useState<string | null>(null)
  const [deleteConfirmKb, setDeleteConfirmKb] = useState<(Partial<KnowledgeBase> & { id: number }) | null>(null)
  const [rebuildStates, setRebuildStates] = useState<Record<number, KnowledgeBaseRebuildState>>({})
  const [rebuildConfirm, setRebuildConfirm] = useState<{
    kbId: number
    kbName: string
    mode: KnowledgeBaseRebuildMode
    currentEmbeddingModel?: string
    nextEmbeddingModel?: string
    pendingMetadata?: { name?: string; rerankModel?: string; visionModel?: string }
    estimate: KnowledgeBaseRebuildEstimate
  } | null>(null)
  const [startingRebuild, setStartingRebuild] = useState(false)
  const [rebuildStartError, setRebuildStartError] = useState<string | null>(null)
  const [deletingKb, setDeletingKb] = useState(false)
  const prevRebuildStatusesRef = useRef<Record<number, KnowledgeBaseRebuildState['status']>>({})
  const dismissedNoticesRef = useRef<Map<number, number | undefined>>(new Map())
  const { invalidateFiles } = useKnowledgeBaseFilesActions()

  const [chatboxAIModels, setChatboxAIModels] = useState<{
    embedding: string
    vision: string
    rerank: string
  } | null>(null)

  const canUseChatboxAIProvider = useMemo(() => {
    return !!(chatboxAIModels && licenseKey)
  }, [chatboxAIModels, licenseKey])

  const isChatboxAIKnowledgeBase = useCallback(
    (kb: KnowledgeBase) => {
      // Use the stored providerMode if available
      if (kb.providerMode) {
        return kb.providerMode === 'chatbox-ai'
      }
      // Fallback for legacy KBs created before providerMode was stored: check embedding model
      if (!chatboxAIModels) return false
      return kb.embeddingModel === chatboxAIModels.embedding
    },
    [chatboxAIModels]
  )

  // Check if there are Chatbox AI KBs but user is not logged in — show login prompt.
  // A KB counts as a Chatbox AI KB when its embedding model is the Chatbox AI embedding model.
  const chatboxAIKbNeedsLogin = useMemo(() => {
    if (canUseChatboxAIProvider) return false
    if (!chatboxAIModels) return false
    // key
    return kbList.some((kb) => kb.embeddingModel === chatboxAIModels.embedding)
  }, [canUseChatboxAIProvider, chatboxAIModels, kbList])

  const [newProviderMode, setNewProviderMode] = useState<'chatbox-ai' | 'custom'>('custom')

  useEffect(() => {
    if (canUseChatboxAIProvider) {
      setNewProviderMode('chatbox-ai')
    } else {
      setNewProviderMode('custom')
    }
  }, [canUseChatboxAIProvider])

  const { providers } = useProviders()

  // One group per provider; Ollama and LM Studio groups also say whether the service runs on this device.
  const getModelList = useCallback(
    (filter: (model: ProviderModelInfo) => boolean) => {
      return providers
        .map((provider) => {
          const service = getLocalService(provider.id)
          const location = service ? getServiceLocation(provider.apiHost || service.defaultApiHost) : undefined
          const locationLabel =
            location === 'local' ? t('This device') : location === 'remote' ? t('Remote server') : undefined
          return {
            group: locationLabel ? `${provider.name} · ${locationLabel}` : provider.name,
            items: (provider.models ?? []).filter(filter).map((model) => ({
              label: `${provider.name} | ${model.nickname || model.modelId}`,
              value: `${provider.id}:${model.modelId}`,
            })),
          }
        })
        .filter((group) => group.items.length > 0)
    },
    [providers, t]
  )

  const { data: onDeviceEmbeddingStatus } = useOnDeviceEmbeddingStatus()

  const embeddingModelList = useMemo(() => {
    return [
      ...onDeviceEmbeddingOptionGroups(
        onDeviceEmbeddingStatus,
        kbList.map((kb) => kb.embeddingModel),
        t('Downloaded by Chatbox')
      ),
      ...getModelList((model) => !!model.type && model.type === 'embedding'),
    ]
  }, [getModelList, onDeviceEmbeddingStatus, kbList, t])

  const rerankModelList = useMemo(() => {
    return getModelList((model) => model.type === 'rerank')
  }, [getModelList])

  const visionModelList = useMemo(() => {
    return getModelList((model) => supportsModelVision(model))
  }, [getModelList])

  const knowledgeBaseController = useMemo(() => {
    return platform.getKnowledgeBaseController()
  }, [])

  const getProviderName = useCallback(
    (providerId: string) => {
      if (providerId === ON_DEVICE_PROVIDER_ID) return t('Downloaded by Chatbox')
      if (SystemProviders().some((it) => it.id === providerId)) {
        return SystemProviders().find((it) => it.id === providerId)?.name
      }

      const customProvider = customProviders?.find((it) => it.id === providerId)
      if (customProvider) {
        return customProvider.name
      }

      return providerId
    },
    [customProviders, t]
  )

  const getModelName = useCallback(
    (providerId: string, modelId: string) => {
      if (providerId === ON_DEVICE_PROVIDER_ID && modelId === ON_DEVICE_EMBEDDING_MODEL.id) {
        return ON_DEVICE_EMBEDDING_MODEL.name
      }
      const provider = providers.find((it) => it.id === providerId)
      if (provider) {
        const model = provider.models?.find((it) => it.modelId === modelId)
        if (model) {
          return model.nickname || model.modelId
        }
      }
    },
    [providers]
  )

  const isProviderAvailable = useCallback(
    (modelString: string) => {
      const parsed = parseKnowledgeBaseModelString(modelString)
      if (!parsed) return false
      // Until its status loads, the downloaded model is not flagged.
      if (parsed.providerId === ON_DEVICE_PROVIDER_ID) return onDeviceEmbeddingStatus?.installed ?? true
      return providers.some((provider) => provider.id === parsed.providerId)
    },
    [providers, onDeviceEmbeddingStatus]
  )

  function formatModelName(model: string) {
    const parsed = parseKnowledgeBaseModelString(model)
    if (!parsed) return t('Unknown')
    const { providerId, modelId } = parsed
    const providerName = getProviderName(providerId)
    const modelName = getModelName(providerId, modelId) || modelId
    return `${providerName} | ${modelName}`
  }

  function formatParserType(parserType?: DocumentParserType): string {
    switch (parserType) {
      case 'chatbox-ai':
        return 'Chatbox AI'
      case 'mineru':
        return 'MinerU'
      default:
        return t('Local')
    }
  }

  const fetchKbList = useCallback(async () => {
    try {
      const list = await knowledgeBaseController.list()
      if (list) {
        setKbList(list)
      }
    } catch (error) {
      toastError(t('Failed to fetch knowledge base list, Error: {{error}}', { error: error }))
    }
  }, [knowledgeBaseController, t])

  useEffect(() => {
    void fetchKbList()
  }, [fetchKbList])

  // Fetch Chatbox AI models configuration
  useEffect(() => {
    const fetchChatboxAIModels = async () => {
      try {
        const config = await remote.getRemoteConfig('knowledge_base_models')
        if (config.knowledge_base_models) {
          setChatboxAIModels(config.knowledge_base_models)
        }
      } catch (error) {
        toastError(t('Failed to fetch Chatbox AI models config, Error: {{error}}', { error: error }))
      }
    }
    void fetchChatboxAIModels()
  }, [t])

  const createKb = async () => {
    if (!newKbName) return

    let embeddingModel: string
    let rerankModel: string
    let visionModel: string
    let documentParser: DocumentParserConfig | undefined

    if (newProviderMode === 'chatbox-ai') {
      if (!chatboxAIModels) return
      embeddingModel = chatboxAIModels.embedding
      rerankModel = chatboxAIModels.rerank
      visionModel = chatboxAIModels.vision
      // Chatbox AI mode uses local parsing by default to save compute points
      // Users can retry with server parsing (Chatbox AI) if local parsing fails
      documentParser = { type: 'local' }
    } else {
      if (!newEmbeddingModel) return
      embeddingModel = newEmbeddingModel
      rerankModel = newRerankModel || ''
      visionModel = newVisionModel || ''
      // Custom mode uses the selected parser config
      documentParser = newDocumentParser
    }

    setCreatingKb(true)
    setCreateError(null)
    try {
      await knowledgeBaseController.create({
        name: newKbName,
        embeddingModel: embeddingModel,
        rerankModel: rerankModel,
        visionModel: visionModel,
        documentParser: documentParser,
        providerMode: newProviderMode,
      })

      trackEvent('knowledge_base_created', {
        provider_mode: newProviderMode,
        document_parser: documentParser?.type || 'global',
        has_rerank_model: Boolean(rerankModel),
        has_vision_model: Boolean(visionModel),
      })

      setNewKbName('')
      setNewProviderMode('chatbox-ai')
      setNewEmbeddingModel(null)
      setNewRerankModel(null)
      setNewVisionModel(null)
      setNewDocumentParser({ type: 'local' })
      setCreateError(null)
      setShowCreate(false)
      await fetchKbList()
    } catch (e) {
      const errorMessage = e instanceof Error ? e.message : String(e)
      setCreateError(errorMessage)
      toastError(t('Failed to create knowledge base, Error: {{error}}', { error: errorMessage }))
    } finally {
      setCreatingKb(false)
    }
  }

  const handleEditKb = (kb: KnowledgeBase) => {
    setEditKb(kb)
    setEditEmbeddingModel(kb.embeddingModel ? `${kb.embeddingModel}` : null)
    setEditOriginalEmbeddingModel(kb.embeddingModel ? `${kb.embeddingModel}` : null)
    setEditRerankModel(kb.rerankModel ? `${kb.rerankModel}` : null)
    setEditVisionModel(kb.visionModel ? `${kb.visionModel}` : null)
  }

  const handleSaveEditKb = async () => {
    if (!editKb) return

    const isCustom = !isChatboxAIKnowledgeBase(editKb as KnowledgeBase)
    const embeddingChanged =
      isCustom && Boolean(editEmbeddingModel) && editEmbeddingModel !== editOriginalEmbeddingModel

    if (embeddingChanged && editEmbeddingModel) {
      try {
        const estimate = await knowledgeBaseController.getRebuildEstimate(editKb.id, 'change-embedding')
        setRebuildStartError(null)
        setRebuildConfirm({
          kbId: editKb.id,
          kbName: editKb.name || '',
          mode: 'change-embedding',
          currentEmbeddingModel: editOriginalEmbeddingModel || undefined,
          nextEmbeddingModel: editEmbeddingModel,
          pendingMetadata: {
            name: editKb.name,
            rerankModel: editRerankModel || '',
            visionModel: editVisionModel || '',
          },
          estimate,
        })
      } catch (e) {
        toastError(
          t('Failed to prepare index rebuild, Error: {{error}}', { error: e instanceof Error ? e.message : e })
        )
      }
      return
    }

    try {
      await knowledgeBaseController.update({
        id: editKb.id,
        name: editKb.name,
        rerankModel: editRerankModel || '',
        visionModel: editVisionModel || '',
      })
      setEditKb(null)
      setEditEmbeddingModel(null)
      setEditOriginalEmbeddingModel(null)
      setEditRerankModel(null)
      setEditVisionModel(null)
      await fetchKbList()
    } catch (e) {
      toastError(t('Failed to update knowledge base, Error: {{error}}', { error: e }))
    }
  }

  const handleRequestUpgradeLegacy = useCallback(
    async (kb: KnowledgeBase) => {
      try {
        const estimate = await knowledgeBaseController.getRebuildEstimate(kb.id, 'upgrade-legacy')
        setRebuildStartError(null)
        setRebuildConfirm({
          kbId: kb.id,
          kbName: kb.name,
          mode: 'upgrade-legacy',
          currentEmbeddingModel: kb.embeddingModel,
          estimate,
        })
      } catch (e) {
        toastError(
          t('Failed to prepare index rebuild, Error: {{error}}', { error: e instanceof Error ? e.message : e })
        )
      }
    },
    [knowledgeBaseController, t]
  )

  const handleConfirmRebuild = async () => {
    if (!rebuildConfirm || startingRebuild) return
    setStartingRebuild(true)
    setRebuildStartError(null)
    try {
      let nextState: KnowledgeBaseRebuildState
      let metadataUpdated = false
      if (rebuildConfirm.mode === 'change-embedding' && rebuildConfirm.nextEmbeddingModel) {
        nextState = await knowledgeBaseController.changeEmbeddingModel(
          rebuildConfirm.kbId,
          rebuildConfirm.nextEmbeddingModel
        )
        if (rebuildConfirm.pendingMetadata) {
          try {
            await knowledgeBaseController.update({
              id: rebuildConfirm.kbId,
              name: rebuildConfirm.pendingMetadata.name,
              rerankModel: rebuildConfirm.pendingMetadata.rerankModel,
              visionModel: rebuildConfirm.pendingMetadata.visionModel,
            })
            metadataUpdated = true
          } catch (updateError) {
            toastError(t('Failed to update knowledge base, Error: {{error}}', { error: updateError }))
          }
        }
        setEditKb(null)
        setEditEmbeddingModel(null)
        setEditOriginalEmbeddingModel(null)
        setEditRerankModel(null)
        setEditVisionModel(null)
      } else {
        nextState = await knowledgeBaseController.upgradeLegacyIndex(rebuildConfirm.kbId)
      }
      dismissedNoticesRef.current.delete(rebuildConfirm.kbId)
      setRebuildStates((prev) => ({ ...prev, [rebuildConfirm.kbId]: nextState }))
      setRebuildConfirm(null)
      if (metadataUpdated || nextState.status === 'completed') {
        await fetchKbList()
      }
      if (nextState.status === 'completed') {
        invalidateFiles(rebuildConfirm.kbId)
      }
    } catch (e) {
      const errorMessage = e instanceof Error ? e.message : String(e)
      setRebuildStartError(errorMessage)
    } finally {
      setStartingRebuild(false)
    }
  }

  const handleCancelRebuild = useCallback(
    async (kbId: number) => {
      try {
        const nextState = await knowledgeBaseController.cancelRebuild(kbId)
        dismissedNoticesRef.current.delete(kbId)
        setRebuildStates((prev) => ({ ...prev, [kbId]: nextState }))
      } catch (e) {
        toastError(t('Failed to cancel rebuild, Error: {{error}}', { error: e instanceof Error ? e.message : e }))
      }
    },
    [knowledgeBaseController, t]
  )

  const dismissRebuildNotice = useCallback((kbId: number) => {
    setRebuildStates((prev) => {
      const current = prev[kbId]
      dismissedNoticesRef.current.set(kbId, current?.finishedAt)
      const next = { ...prev }
      delete next[kbId]
      return next
    })
  }, [])

  useEffect(() => {
    if (kbList.length === 0) return
    let cancelled = false
    const syncInitialStatuses = async () => {
      const entries = await Promise.all(
        kbList.map(async (kb) => {
          const status = await knowledgeBaseController.getRebuildStatus(kb.id).catch(() => null)
          if (!status || status.status === 'idle') return null
          const isRunning = status.status === 'running' || status.status === 'cancelling'
          if (!isRunning && dismissedNoticesRef.current.has(kb.id)) {
            const dismissedAt = dismissedNoticesRef.current.get(kb.id)
            if (dismissedAt === status.finishedAt) {
              return null
            }
          }
          return [kb.id, status] as const
        })
      )
      if (cancelled) return
      const activeEntries = entries.filter((entry): entry is readonly [number, KnowledgeBaseRebuildState] =>
        Boolean(entry)
      )
      if (activeEntries.length > 0) {
        setRebuildStates((prev) => {
          const next = { ...prev }
          for (const [id, status] of activeEntries) {
            next[id] = status
          }
          return next
        })
      }
    }
    void syncInitialStatuses()
    return () => {
      cancelled = true
    }
  }, [kbList, knowledgeBaseController])

  const activeRebuildKey = useMemo(
    () =>
      Object.values(rebuildStates)
        .filter((state) => state.status === 'running' || state.status === 'cancelling')
        .map((state) => state.kbId)
        .sort((a, b) => a - b)
        .join(','),
    [rebuildStates]
  )

  useEffect(() => {
    if (!activeRebuildKey) return
    const kbIds = activeRebuildKey
      .split(',')
      .map((value) => Number(value))
      .filter((id) => Number.isInteger(id) && id > 0)
    if (kbIds.length === 0) return
    let cancelled = false
    const poll = async () => {
      const updates = await Promise.all(
        kbIds.map(async (kbId) => {
          const status = await knowledgeBaseController.getRebuildStatus(kbId).catch(() => null)
          return status ? ([kbId, status] as const) : null
        })
      )
      if (cancelled) return
      const validUpdates = updates.filter((u): u is readonly [number, KnowledgeBaseRebuildState] => Boolean(u))
      if (validUpdates.length === 0) return
      setRebuildStates((prev) => {
        const next = { ...prev }
        for (const [kbId, status] of validUpdates) {
          next[kbId] = status
        }
        return next
      })
    }
    const timer = setInterval(() => {
      void poll()
    }, 1000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [activeRebuildKey, knowledgeBaseController])

  useEffect(() => {
    const prevStatuses = prevRebuildStatusesRef.current
    for (const state of Object.values(rebuildStates)) {
      const prevStatus = prevStatuses[state.kbId]
      if ((prevStatus === 'running' || prevStatus === 'cancelling') && state.status === 'completed') {
        void fetchKbList()
        invalidateFiles(state.kbId)
      }
      prevStatuses[state.kbId] = state.status
    }
  }, [fetchKbList, invalidateFiles, rebuildStates])

  const handleDeleteKb = async () => {
    if (!deleteConfirmKb || deletingKb) return
    const targetId = deleteConfirmKb.id
    setDeletingKb(true)
    try {
      await knowledgeBaseController.delete(targetId)
      uiStore.getState().pruneDeletedKnowledgeBase(targetId)
      dismissedNoticesRef.current.delete(targetId)
      delete prevRebuildStatusesRef.current[targetId]
      setRebuildStates((prev) => {
        const next = { ...prev }
        delete next[targetId]
        return next
      })
      setDeleteConfirmKb(null)
      setEditKb(null)
      await fetchKbList()
    } catch (error) {
      console.error('Failed to delete knowledge base:', error)
      toastError(error instanceof Error ? error.message : String(error))
    } finally {
      setDeletingKb(false)
    }
  }

  return (
    <SettingsPage
      title={t('Knowledge Base')}
      description={t('Documents the model can search when a knowledge base is attached to a chat.')}
      action={
        <Button
          variant="light"
          size="compact-sm"
          leftSection={<ScalableIcon icon={IconPlus} size={14} />}
          onClick={() => setShowCreate(true)}
        >
          {t('Add')}
        </Button>
      }
    >
      <Modal
        opened={showCreate}
        onClose={() => {
          if (!creatingKb) {
            setCreateError(null)
            setShowCreate(false)
          }
        }}
        title={t('Create Knowledge Base')}
        centered
      >
        <Stack gap="md">
          <KnowledgeBaseNameInput value={newKbName} onChange={setNewKbName} autoFocus />

          <KnowledgeBaseProviderModeSelect
            value={newProviderMode}
            onChange={(mode) => {
              setCreateError(null)
              setNewProviderMode(mode)
            }}
            isChatboxAIDisabled={!canUseChatboxAIProvider}
          />

          {newProviderMode === 'chatbox-ai' ? (
            <KnowledgeBaseChatboxAIInfo hasError={!chatboxAIModels} />
          ) : (
            <>
              <DocumentParserSelector parserConfig={newDocumentParser} onParserConfigChange={setNewDocumentParser} />
              <KnowledgeBaseModelSelectors
                embeddingModelList={embeddingModelList}
                rerankModelList={rerankModelList}
                visionModelList={visionModelList}
                embeddingModel={newEmbeddingModel}
                rerankModel={newRerankModel}
                visionModel={newVisionModel}
                onEmbeddingModelChange={(value) => {
                  setCreateError(null)
                  setNewEmbeddingModel(value)
                }}
                onRerankModelChange={setNewRerankModel}
                onVisionModelChange={setNewVisionModel}
              />
            </>
          )}

          {createError && (
            <Alert variant="light" color="chatbox-error" icon={<IconAlertTriangle size={16} />}>
              <Text size="xs">{createError}</Text>
            </Alert>
          )}

          <KnowledgeBaseFormActions
            onCancel={() => {
              setCreateError(null)
              setShowCreate(false)
            }}
            onConfirm={createKb}
            confirmText={t('Create')}
            isConfirmLoading={creatingKb}
            isConfirmDisabled={
              !newKbName || (newProviderMode === 'chatbox-ai' ? !canUseChatboxAIProvider : !newEmbeddingModel)
            }
          />
        </Stack>
      </Modal>
      <Modal opened={!!editKb} onClose={() => setEditKb(null)} title={t('Edit Knowledge Base')} centered>
        <Stack gap="md">
          <KnowledgeBaseNameInput
            value={editKb?.name || ''}
            onChange={(value) => editKb && setEditKb({ ...editKb, name: value })}
            label={t('Name') as string}
          />
          {editKb && isChatboxAIKnowledgeBase(editKb as KnowledgeBase) ? (
            <KnowledgeBaseChatboxAIInfo showModelsLabel />
          ) : (
            <>
              <DocumentParserDisplay parserType={editKb?.documentParser?.type} />
              <KnowledgeBaseModelSelectors
                embeddingModelList={embeddingModelList}
                rerankModelList={rerankModelList}
                visionModelList={visionModelList}
                embeddingModel={editEmbeddingModel}
                rerankModel={editRerankModel}
                visionModel={editVisionModel}
                onEmbeddingModelChange={setEditEmbeddingModel}
                onRerankModelChange={setEditRerankModel}
                onVisionModelChange={setEditVisionModel}
                isEmbeddingDisabled={Boolean(
                  editKb &&
                    (rebuildStates[editKb.id]?.status === 'running' ||
                      rebuildStates[editKb.id]?.status === 'cancelling')
                )}
              />
              <ServiceModelNotice embeddingModel={editEmbeddingModel || editKb?.embeddingModel} />
            </>
          )}
          <KnowledgeBaseFormActions
            onCancel={() => setEditKb(null)}
            onConfirm={handleSaveEditKb}
            confirmText={t('Save')}
            showDelete
            onDelete={() => setDeleteConfirmKb(editKb)}
          />
        </Stack>
      </Modal>
      {/* Delete Confirmation Modal */}
      <Modal
        opened={!!rebuildConfirm}
        onClose={() => {
          if (!startingRebuild) {
            setRebuildStartError(null)
            setRebuildConfirm(null)
          }
        }}
        title={
          rebuildConfirm?.mode === 'upgrade-legacy'
            ? t('Upgrade Knowledge Base Index')
            : t('Change Embedding Model & Rebuild Index')
        }
        centered
      >
        {rebuildConfirm && (
          <Stack gap="sm">
            <Text size="sm">
              {rebuildConfirm.mode === 'upgrade-legacy'
                ? t(
                    'Upgrade {{count}} older document(s) in "{{name}}" to the new structured index to get the best search and citation experience:',
                    { count: rebuildConfirm.estimate.fileCount, name: rebuildConfirm.kbName }
                  )
                : t(
                    'Switching the embedding model for "{{name}}" will rebuild vectors in the background using existing text blocks.',
                    { name: rebuildConfirm.kbName }
                  )}
            </Text>
            {rebuildConfirm.mode === 'upgrade-legacy' && (
              <Alert variant="light" color="chatbox-brand" p="xs">
                <Stack gap={4}>
                  <Text size="xs">
                    •{' '}
                    {t(
                      'Higher search accuracy: preserves headings, tables, formulas, and code blocks instead of splitting mid-section.'
                    )}
                  </Text>
                  <Text size="xs">
                    •{' '}
                    {t(
                      'Richer citations & navigation: enables chapter paths, PDF page numbers, and outline jump in the citation viewer.'
                    )}
                  </Text>
                  <Text size="xs">
                    •{' '}
                    {t(
                      'Zero downtime: your existing index remains searchable during the upgrade and you can cancel anytime.'
                    )}
                  </Text>
                </Stack>
              </Alert>
            )}
            {rebuildConfirm.mode === 'change-embedding' && rebuildConfirm.nextEmbeddingModel && (
              <Alert variant="light" color="chatbox-brand" p="xs">
                <Text size="xs">
                  {rebuildConfirm.currentEmbeddingModel
                    ? `${formatModelName(rebuildConfirm.currentEmbeddingModel)} → ${formatModelName(rebuildConfirm.nextEmbeddingModel)}`
                    : formatModelName(rebuildConfirm.nextEmbeddingModel)}
                </Text>
              </Alert>
            )}
            <Stack gap={4}>
              <Text size="xs" c="dimmed">
                {t('Documents to re-index: {{count}}', { count: rebuildConfirm.estimate.fileCount })}
              </Text>
              <Text size="xs" c="dimmed">
                {t('Text blocks: {{count}}', { count: rebuildConfirm.estimate.blockCount })}
              </Text>
              <Text size="xs" c="dimmed">
                {t('Estimated tokens: ~{{tokens}}', {
                  tokens: rebuildConfirm.estimate.estimatedTokens.toLocaleString(),
                })}
              </Text>
            </Stack>
            <Text size="xs" c="dimmed">
              {t(
                'Your existing index stays searchable during the rebuild. Remote embedding providers may incur API usage charges.'
              )}
            </Text>
            {rebuildConfirm.estimate.processingFileCount > 0 && (
              <Alert variant="light" color="chatbox-warning" p="xs" icon={<IconAlertTriangle size={14} />}>
                <Text size="xs">
                  {t('Please wait for files currently being indexed to finish or pause them before rebuilding.')}
                </Text>
              </Alert>
            )}
            {rebuildStartError && (
              <Alert variant="light" color="chatbox-error" p="xs" icon={<IconAlertTriangle size={14} />}>
                <Text size="xs">{rebuildStartError}</Text>
              </Alert>
            )}
            <Group justify="flex-end" mt="xs">
              <Button
                variant="default"
                disabled={startingRebuild}
                onClick={() => {
                  setRebuildStartError(null)
                  setRebuildConfirm(null)
                }}
              >
                {t('Cancel')}
              </Button>
              <Button
                loading={startingRebuild}
                disabled={
                  rebuildConfirm.estimate.processingFileCount > 0 ||
                  (rebuildConfirm.mode === 'upgrade-legacy' && rebuildConfirm.estimate.fileCount === 0)
                }
                onClick={() => void handleConfirmRebuild()}
              >
                {rebuildConfirm.mode === 'upgrade-legacy' ? t('Start Upgrade') : t('Start Rebuild')}
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
      <Modal
        opened={!!deleteConfirmKb}
        onClose={() => {
          if (!deletingKb) {
            setDeleteConfirmKb(null)
          }
        }}
        title={t('Delete Knowledge Base')}
        centered
        size="sm"
      >
        <Stack gap="md">
          <Text size="sm">
            {t('Are you sure you want to delete the knowledge base')} "{deleteConfirmKb?.name}"?
          </Text>
          <Text size="sm" c="dimmed">
            {t('This action cannot be undone. All documents and their embeddings will be permanently deleted.')}
          </Text>
          <Group justify="flex-end">
            <Button variant="default" disabled={deletingKb} onClick={() => setDeleteConfirmKb(null)}>
              {t('Cancel')}
            </Button>
            <Button color="red" loading={deletingKb} onClick={handleDeleteKb}>
              {t('Delete')}
            </Button>
          </Group>
        </Stack>
      </Modal>
      {chatboxAIKbNeedsLogin && (
        <Alert variant="light" color="orange" icon={<IconAlertTriangle size={16} />} title={t('Sign in to Chatbox AI')}>
          <Text size="sm">
            {t(
              'Your Chatbox AI knowledge base requires an active login. Please sign in to Chatbox AI to use this knowledge base.'
            )}
          </Text>
          <Group mt="sm">
            <Button
              size="xs"
              variant="light"
              leftSection={<IconLogin size={14} />}
              onClick={() => navigateToSettings('chatbox-ai')}
            >
              {t('Log in to Chatbox AI')}
            </Button>
          </Group>
        </Alert>
      )}
      {kbList.length === 0 && (
        <SettingsSection>
          <SettingsListItem className="!flex-col !items-center !py-8 text-center">
            <ScalableIcon icon={IconInfoCircle} size={40} color="var(--chatbox-tint-tertiary)" />
            <Stack gap="xs" align="center">
              <Text fw={500}>{t('No Knowledge Base Yet')}</Text>
              <Text size="sm" c="chatbox-tertiary" maw={400}>
                {t(
                  'Create your first knowledge base to start adding documents and enhance your AI conversations with contextual information.'
                )}
              </Text>
            </Stack>
            <Button
              variant="light"
              size="sm"
              leftSection={<ScalableIcon icon={IconPlus} size={16} />}
              onClick={() => setShowCreate(true)}
            >
              {t('Create First Knowledge Base')}
            </Button>
          </SettingsListItem>
        </SettingsSection>
      )}
      {kbList.map((kb) => (
        <SettingsSection
          key={kb.id}
          title={kb.name}
          description={
            <Group gap="xs" wrap="wrap" align="center" mt={4}>
              {isChatboxAIKnowledgeBase(kb) ? (
                <>
                  <Text span size="xs" c="chatbox-tertiary">
                    {t('Models')}:
                  </Text>
                  <ModelPill
                    modelValue={'Chatbox AI'}
                    formatModelName={() => 'Chatbox AI'}
                    isProviderAvailable={() => canUseChatboxAIProvider}
                    type="embedding"
                    t={t}
                    unavailableTooltip={
                      !isLoggedIn
                        ? String(t('Sign in to Chatbox AI to use this knowledge base'))
                        : String(t('Provider unavailable'))
                    }
                    onUnavailableClick={!isLoggedIn ? () => navigateToSettings('chatbox-ai') : undefined}
                  />
                </>
              ) : (
                <>
                  <Text span size="xs" c="chatbox-tertiary">
                    {t('Parser')}:
                  </Text>
                  <Pill>{formatParserType(kb.documentParser?.type)}</Pill>
                  <Text span size="xs" c="chatbox-tertiary">
                    {t('Embedding')}:
                  </Text>
                  <ModelPill
                    modelValue={kb.embeddingModel}
                    formatModelName={formatModelName}
                    isProviderAvailable={isProviderAvailable}
                    type="embedding"
                    t={t}
                    unavailableTooltip={
                      isOnDeviceModelString(kb.embeddingModel)
                        ? String(
                            t('Download {{name}} in Local Models to use this knowledge base', {
                              name: ON_DEVICE_EMBEDDING_MODEL.name,
                            })
                          )
                        : undefined
                    }
                    onUnavailableClick={
                      isOnDeviceModelString(kb.embeddingModel) ? () => navigateToSettings('local-models') : undefined
                    }
                  />
                  <Text span size="xs" c="chatbox-tertiary">
                    {t('Rerank')}:
                  </Text>
                  <ModelPill
                    modelValue={kb.rerankModel}
                    formatModelName={formatModelName}
                    isProviderAvailable={isProviderAvailable}
                    type="rerank"
                    t={t}
                  />
                  <Text span size="xs" c="chatbox-tertiary">
                    {t('Vision')}:
                  </Text>
                  <ModelPill
                    modelValue={kb.visionModel}
                    formatModelName={formatModelName}
                    isProviderAvailable={isProviderAvailable}
                    type="vision"
                    t={t}
                  />
                </>
              )}
            </Group>
          }
          action={
            <Button size="compact-sm" variant="subtle" color="chatbox-gray" onClick={() => handleEditKb(kb)}>
              {t('Edit')}
            </Button>
          }
        >
          <SettingsListItem className="!block">
            {(() => {
              const rebuildState = rebuildStates[kb.id]
              if (!rebuildState || rebuildState.status === 'idle') return null
              const isActive = rebuildState.status === 'running' || rebuildState.status === 'cancelling'
              const percent =
                rebuildState.totalChunks > 0
                  ? Math.min(100, Math.round((rebuildState.processedChunks / rebuildState.totalChunks) * 100))
                  : rebuildState.status === 'completed'
                    ? 100
                    : 0
              if (isActive) {
                return (
                  <Alert variant="light" color="chatbox-brand" mb="sm" p="xs">
                    <Stack gap={6}>
                      <Group justify="space-between" gap="xs" wrap="nowrap">
                        <Text size="xs" fw={500}>
                          {rebuildState.mode === 'upgrade-legacy'
                            ? t('Upgrading knowledge base index...')
                            : t('Rebuilding index with new embedding model...')}
                        </Text>
                        <Button
                          size="compact-xs"
                          variant="subtle"
                          color="chatbox-error"
                          loading={rebuildState.status === 'cancelling'}
                          onClick={() => void handleCancelRebuild(kb.id)}
                        >
                          {t('Cancel')}
                        </Button>
                      </Group>
                      <Progress value={percent} size="xs" animated />
                      <Group justify="space-between" gap="xs">
                        <Text size="xs" c="dimmed">
                          {t('Files: {{done}}/{{total}} · Chunks: {{chunksDone}}/{{chunksTotal}}', {
                            done: rebuildState.processedFiles,
                            total: rebuildState.totalFiles,
                            chunksDone: rebuildState.processedChunks,
                            chunksTotal: rebuildState.totalChunks,
                          })}
                        </Text>
                        <Text size="xs" c="dimmed">
                          {percent}%
                        </Text>
                      </Group>
                    </Stack>
                  </Alert>
                )
              }
              if (rebuildState.status === 'failed') {
                return (
                  <Alert
                    variant="light"
                    color="chatbox-error"
                    mb="sm"
                    p="xs"
                    withCloseButton
                    onClose={() => dismissRebuildNotice(kb.id)}
                    icon={<IconAlertTriangle size={14} />}
                  >
                    <Text size="xs">
                      {t('Index rebuild failed; previous index preserved. {{error}}', {
                        error: rebuildState.error || '',
                      })}
                    </Text>
                  </Alert>
                )
              }
              if (rebuildState.status === 'cancelled') {
                return (
                  <Alert
                    variant="light"
                    color="chatbox-warning"
                    mb="sm"
                    p="xs"
                    withCloseButton
                    onClose={() => dismissRebuildNotice(kb.id)}
                  >
                    <Text size="xs">{t('Index rebuild cancelled. Previous index has been preserved.')}</Text>
                  </Alert>
                )
              }
              return (
                <Alert
                  variant="light"
                  color="chatbox-success"
                  mb="sm"
                  p="xs"
                  withCloseButton
                  onClose={() => dismissRebuildNotice(kb.id)}
                  icon={<IconCheck size={14} />}
                >
                  <Text size="xs">{t('Index rebuild completed.')}</Text>
                </Alert>
              )
            })()}
            <KnowledgeBaseDocuments
              knowledgeBase={kb}
              isRebuilding={rebuildStates[kb.id]?.status === 'running' || rebuildStates[kb.id]?.status === 'cancelling'}
              onUpgradeLegacy={() => void handleRequestUpgradeLegacy(kb)}
              onFilesMutated={() => void fetchKbList()}
            />
          </SettingsListItem>
        </SettingsSection>
      ))}
    </SettingsPage>
  )
}

export default KnowledgeBasePage
