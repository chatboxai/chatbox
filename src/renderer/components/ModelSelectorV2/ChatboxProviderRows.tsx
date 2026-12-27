import { Button, Flex, Text } from '@mantine/core'
import type { ProviderModelInfo } from '@shared/types'
import { ModelProviderEnum } from '@shared/types'
import { IconChevronDown } from '@tabler/icons-react'
import clsx from 'clsx'
import type { Dispatch, SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import { trackProTrialUpgradeClick, trackUpgradeModelClick } from '@/analytics/model-selection'
import type { ChatboxAIModelList } from '@/packages/remote'
import platform from '@/platform'
import { ScalableIcon } from '../common/ScalableIcon'
import {
  type ChatboxAIGroupView,
  getChatboxAIModelName,
  isChatboxAIAdvancedGroup,
  isChatboxAIModelLocked,
  modelMatchesSearch,
} from './chatboxCatalog'
import { FALLBACK_UPGRADE_URL, MOBILE_TAP_RESET_STYLE } from './constants'
import { getGroupLabel, toProviderModelInfo } from './helpers'
import { ModelRow } from './ModelRow'
import { ProviderRowHeader } from './ProviderRowHeader'
import type { ChatboxAIModel, DetailModel } from './types'
import { useChatboxAIProTrial } from './useChatboxAIProTrial'

type FavoriteSetting = {
  provider: string
  model: string
}

export function ChatboxProviderRows({
  catalog,
  provider,
  favoriteOnly,
  favorites,
  search,
  groups,
  collapsed,
  collapsedGroupIds,
  advancedExpanded,
  selectedProviderId,
  selectedModelId,
  isMobile,
  modelDisabledCheck,
  chatboxFilter,
  isFavorited,
  onToggleProvider,
  onToggleGroup,
  onSetAdvancedExpanded,
  onSelect,
  onToggleFavorite,
  onShowMobileDetail,
  onDesktopDetailOpen,
  onDesktopDetailClose,
  onDisabledSelect,
  onClaimProTrial,
  pageName,
}: {
  catalog: ChatboxAIModelList
  provider: { id: string; name: string }
  favoriteOnly: boolean
  favorites?: FavoriteSetting[]
  search: string
  groups: ChatboxAIGroupView[]
  collapsed: boolean
  collapsedGroupIds: Set<string>
  advancedExpanded: boolean
  selectedProviderId?: string
  selectedModelId?: string
  isMobile: boolean
  modelDisabledCheck?: (model: ProviderModelInfo, providerId?: string) => string | undefined
  chatboxFilter: (model: ChatboxAIModel) => boolean
  isFavorited: (providerId: string, modelId: string) => boolean
  onToggleProvider: () => void
  onToggleGroup: (groupId: string) => void
  onSetAdvancedExpanded: Dispatch<SetStateAction<boolean>>
  onSelect: (providerId: string, modelId: string) => void
  onToggleFavorite: (providerId: string, modelId: string) => void
  onShowMobileDetail: (detail: DetailModel) => void
  onDesktopDetailOpen: (
    key: string,
    detail: DetailModel,
    pricingLink: string | undefined,
    anchor: HTMLElement,
    upgradeLink?: string
  ) => void
  onDesktopDetailClose: () => void
  onDisabledSelect: (modelId: string) => void
  onClaimProTrial: () => void
  pageName?: string
}) {
  const { t } = useTranslation()
  const proTrial = useChatboxAIProTrial(catalog.license)
  const selectedProviderMatches =
    selectedProviderId === provider.id ||
    (provider.name === 'Chatbox AI' && selectedProviderId === ModelProviderEnum.ChatboxAI)
  const favoriteSet = new Set(
    (favorites || []).filter((favorite) => favorite.provider === provider.id).map((favorite) => favorite.model)
  )
  if (favoriteOnly && favoriteSet.size === 0) return null

  const modelCount = catalog.groups.reduce(
    (count, group) =>
      count +
      group.modelIds.filter((modelId) => {
        const model = catalog.models[modelId]
        return model ? chatboxFilter(model) : false
      }).length,
    0
  )
  if (modelCount === 0) return null

  const renderGroups = favoriteOnly
    ? catalog.groups.map((group) => ({
        id: group.id,
        modelIds: group.modelIds.filter((modelId) => {
          const model = catalog.models[modelId]
          if (!model || !favoriteSet.has(modelId) || !chatboxFilter(model)) return false
          return modelMatchesSearch(model, search, provider.name)
        }),
        total: group.modelIds.length,
        isAdvanced: isChatboxAIAdvancedGroup(group.id),
        isLocked: isChatboxAIModelLocked(group.id, catalog.license),
        isFeaturedOnly: false,
      }))
    : groups
  const rows = renderGroups.map((group) => {
    const groupRows = group.modelIds
      .map((modelId) => {
        const model = catalog.models[modelId]
        if (!model) return null
        const providerModel = toProviderModelInfo(model)
        const locked = group.isLocked
        const disabledReason = locked
          ? undefined
          : model.access.available
            ? modelDisabledCheck?.(providerModel, provider.id)
            : t('Unavailable')
        const detail: DetailModel = {
          providerId: provider.id,
          providerName: provider.name,
          modelId,
          name: getChatboxAIModelName(model),
          capabilities: providerModel.capabilities,
          costLevel: model.costLevel,
          description: model.description,
          pricing: model.pricing,
          locked,
          disabledReason,
        }
        const detailKey = `${provider.id}/${modelId}`
        return (
          <ModelRow
            key={detailKey}
            detail={detail}
            providerModel={providerModel}
            selected={selectedProviderMatches && selectedModelId === modelId}
            favorited={isFavorited(provider.id, modelId)}
            locked={locked}
            mobile={isMobile}
            brandedInset
            onSelect={() => onSelect(provider.id, modelId)}
            onFavorite={() => onToggleFavorite(provider.id, modelId)}
            onShowDetail={() => onShowMobileDetail(detail)}
            onDesktopDetailOpen={(anchor) =>
              onDesktopDetailOpen(detailKey, detail, catalog.links?.modelPricing, anchor, catalog.links?.upgrade)
            }
            onDesktopDetailClose={onDesktopDetailClose}
            onDisabledSelect={() => onDisabledSelect(detail.modelId)}
          />
        )
      })
      .filter((row) => row !== null)

    if (favoriteOnly && groupRows.length === 0) return null

    const groupCollapsed = collapsedGroupIds.has(group.id)
    return (
      <div key={group.id}>
        {!favoriteOnly && (
          <Flex
            component="button"
            type="button"
            align="center"
            gap="xs"
            className="w-full min-h-9 pl-4 pr-2.5 py-2 border-0 border-b border-solid border-chatbox-border-primary bg-chatbox-background-secondary text-chatbox-tint-secondary cursor-pointer focus:outline-none focus-visible:outline-none hover:bg-chatbox-background-secondary-hover active:bg-chatbox-background-secondary-hover"
            style={isMobile ? MOBILE_TAP_RESET_STYLE : undefined}
            onClick={() => onToggleGroup(group.id)}
          >
            <Text span fw={650} size="sm" lh={1.15}>
              {getGroupLabel(group.id, t)}:
            </Text>
            {group.isLocked && isChatboxAIAdvancedGroup(group.id) && (
              <Text
                span
                td="underline"
                c="chatbox-brand"
                onClick={(event) => {
                  event.stopPropagation()
                  if (proTrial.canClaim) {
                    onClaimProTrial()
                    return
                  }
                  if (pageName && selectedModelId) {
                    trackUpgradeModelClick(pageName, 'list_model', selectedModelId)
                  }
                  proTrial.reportUpgradeClick(selectedModelId)
                  platform.openLink(catalog.links?.upgrade || FALLBACK_UPGRADE_URL)
                }}
              >
                {proTrial.canClaim ? t('Free trial for a limited time') : t('Upgrade to Pro')}
              </Text>
            )}
            {proTrial.activeUntil && isChatboxAIAdvancedGroup(group.id) && (
              <Text
                span
                td="underline"
                c="chatbox-brand"
                onClick={(event) => {
                  event.stopPropagation()
                  if (pageName) trackProTrialUpgradeClick(pageName, selectedModelId)
                  platform.openLink(catalog.links?.upgrade || FALLBACK_UPGRADE_URL)
                }}
              >
                {t('On trial: ends {{time}}', { time: proTrial.activeUntil })}
              </Text>
            )}
          </Flex>
        )}
        {groupRows}
        {!groupCollapsed && (
          <>
            {!favoriteOnly && group.isLocked && group.isFeaturedOnly && group.total > group.modelIds.length && (
              <Button
                variant="transparent"
                size="xs"
                fullWidth
                rightSection={<ScalableIcon icon={IconChevronDown} size={14} />}
                onClick={() => onSetAdvancedExpanded(true)}
              >
                {t('View all advanced models')}
              </Button>
            )}
            {!favoriteOnly && group.isLocked && advancedExpanded && isChatboxAIAdvancedGroup(group.id) && (
              <Button
                variant="transparent"
                size="xs"
                fullWidth
                rightSection={<ScalableIcon icon={IconChevronDown} size={14} className="rotate-180" />}
                onClick={() => onSetAdvancedExpanded(false)}
              >
                {t('Collapse')}
              </Button>
            )}
          </>
        )}
      </div>
    )
  })

  return (
    <section
      className={clsx(
        'relative border-0 border-b border-solid border-chatbox-border-primary',
        isMobile ? 'mb-2' : 'mb-1'
      )}
    >
      <div aria-hidden className="absolute bottom-0 left-0 top-0 w-[3px] bg-chatbox-tint-brand" />
      <ProviderRowHeader
        provider={provider}
        modelCount={modelCount}
        collapsed={collapsed}
        variant="chatbox"
        onToggle={onToggleProvider}
      />
      {!collapsed && rows}
    </section>
  )
}
