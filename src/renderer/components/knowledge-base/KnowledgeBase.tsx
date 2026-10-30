import { Alert, Button, Flex, Group, Pill, Stack, Text } from '@mantine/core'
import { SystemProviders } from '@shared/defaults'
import { supportsModelVision } from '@shared/models/capabilities'
import { ON_DEVICE_EMBEDDING_MODEL, ON_DEVICE_PROVIDER_ID } from '@shared/on-device-embedding'
import type { KnowledgeBase, ProviderModelInfo } from '@shared/types'
import type { DocumentParserConfig, DocumentParserType } from '@shared/types/settings'
import { parseKnowledgeBaseModelString } from '@shared/utils/knowledge-base-model-parser'
import { IconAlertTriangle, IconInfoCircle, IconLogin, IconPlus } from '@tabler/icons-react'
import type React from 'react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Modal } from '@/components/layout/Overlay'
import { SettingsListItem, SettingsPage, SettingsSection } from '@/components/settings/SettingsLayout'
import { AppTooltip as Tooltip } from '@/components/ui/tooltip'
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
  const [editRerankModel, setEditRerankModel] = useState<string | null>(null)
  const [editVisionModel, setEditVisionModel] = useState<string | null>(null)
  const [deleteConfirmKb, setDeleteConfirmKb] = useState<(Partial<KnowledgeBase> & { id: number }) | null>(null)
  const [isUnsupportedPlatform, setIsUnsupportedPlatform] = useState(false)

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
    if (isUnsupportedPlatform) return
    try {
      const list = await knowledgeBaseController.list()
      if (list) {
        setKbList(list)
      }
    } catch (error) {
      toastError(t('Failed to fetch knowledge base list, Error: {{error}}', { error: error }))
    }
  }, [knowledgeBaseController, isUnsupportedPlatform, t])

  useEffect(() => {
    void fetchKbList()
  }, [fetchKbList])

  // Check platform compatibility
  useEffect(() => {
    const checkPlatform = async () => {
      try {
        const platformName = await platform.getPlatform()
        const arch = await platform.getArch()
        const isWin32Arm64 = platformName === 'win32' && arch === 'arm64'
        setIsUnsupportedPlatform(isWin32Arm64)
      } catch (error) {
        console.error('Failed to check platform compatibility:', error)
      }
    }
    void checkPlatform()
  }, [])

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

      // Reset form
      setNewKbName('')
      setNewProviderMode('chatbox-ai')
      setNewEmbeddingModel(null)
      setNewRerankModel(null)
      setNewVisionModel(null)
      setNewDocumentParser({ type: 'local' })
      setShowCreate(false)
      await fetchKbList()
    } catch (e) {
      toastError(t('Failed to create knowledge base, Error: {{error}}', { error: e }))
    }
  }

  const handleEditKb = (kb: KnowledgeBase) => {
    setEditKb(kb)
    setEditRerankModel(kb.rerankModel ? `${kb.rerankModel}` : null)
    setEditVisionModel(kb.visionModel ? `${kb.visionModel}` : null)
  }

  const handleSaveEditKb = async () => {
    if (!editKb) return

    try {
      await knowledgeBaseController.update({
        id: editKb.id,
        name: editKb.name,
        rerankModel: editRerankModel || '',
        visionModel: editVisionModel || '',
      })
      setEditKb(null)
      setEditRerankModel(null)
      setEditVisionModel(null)
      await fetchKbList()
    } catch (e) {
      toastError(t('Failed to update knowledge base, Error: {{error}}', { error: e }))
    }
  }

  const handleDeleteKb = async () => {
    if (!deleteConfirmKb) return
    try {
      await knowledgeBaseController.delete(deleteConfirmKb.id)
      setDeleteConfirmKb(null)
      setEditKb(null) // Close edit modal if it's open
      await fetchKbList()
    } catch (error) {
      console.error('Failed to delete knowledge base:', error)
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
          disabled={isUnsupportedPlatform}
        >
          {t('Add')}
        </Button>
      }
    >
      {isUnsupportedPlatform && (
        <Alert
          variant="light"
          color="orange"
          title={t('Platform Not Supported')}
          icon={<ScalableIcon icon={IconInfoCircle} size={16} />}
        >
          <Text size="sm">
            {t(
              'Knowledge Base functionality is not available on Windows ARM64 due to library compatibility issues. This feature is supported on Windows x64, macOS, and Linux.'
            )}
          </Text>
        </Alert>
      )}

      <Modal opened={showCreate} onClose={() => setShowCreate(false)} title={t('Create Knowledge Base')} centered>
        <Stack gap="md">
          <KnowledgeBaseNameInput value={newKbName} onChange={setNewKbName} autoFocus />

          <KnowledgeBaseProviderModeSelect
            value={newProviderMode}
            onChange={setNewProviderMode}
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
                onEmbeddingModelChange={setNewEmbeddingModel}
                onRerankModelChange={setNewRerankModel}
                onVisionModelChange={setNewVisionModel}
              />
            </>
          )}

          <KnowledgeBaseFormActions
            onCancel={() => setShowCreate(false)}
            onConfirm={createKb}
            confirmText={t('Create')}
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
                embeddingModel={editKb ? `${editKb.embeddingModel}` : ''}
                rerankModel={editRerankModel}
                visionModel={editVisionModel}
                onRerankModelChange={setEditRerankModel}
                onVisionModelChange={setEditVisionModel}
                isEmbeddingDisabled
              />
              <ServiceModelNotice embeddingModel={editKb?.embeddingModel} />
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
        opened={!!deleteConfirmKb}
        onClose={() => setDeleteConfirmKb(null)}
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
            <Button variant="default" onClick={() => setDeleteConfirmKb(null)}>
              {t('Cancel')}
            </Button>
            <Button color="red" onClick={handleDeleteKb}>
              {t('Delete')}
            </Button>
          </Group>
        </Stack>
      </Modal>
      {!isUnsupportedPlatform && chatboxAIKbNeedsLogin && (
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
      {!isUnsupportedPlatform && kbList.length === 0 && (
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
      {!isUnsupportedPlatform &&
        kbList.map((kb) => (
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
              <KnowledgeBaseDocuments knowledgeBase={kb} />
            </SettingsListItem>
          </SettingsSection>
        ))}
    </SettingsPage>
  )
}

export default KnowledgeBasePage
