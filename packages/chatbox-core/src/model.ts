/** React Native-safe model/provider entrypoint with explicit registry initialization. */
import '@shared/providers/builtin-registration'

export {
  createModelRegistryLoader,
  MODEL_REGISTRY_CACHE_KEY,
  type ModelRegistryCacheStore,
  type ModelRegistryLoader,
} from '@shared/model-registry/live'
export { supportsModelToolUse, supportsModelVision } from '@shared/models/capabilities'
export type { TokenUsageRecorder } from '@shared/models/token-usage-recording'
export type { ModelInterface } from '@shared/models/types'
export {
  FEATURED_PROVIDER_IDS,
  getVisibleSettingsProviders,
  isSettingsProviderActivated,
} from '@shared/provider-settings-presentation'
export type { ProviderCatalogProjection, ProviderDefinition } from '@shared/providers'
export {
  getAllProviders,
  getBuiltinProviderIds,
  getModel,
  getProviderDefinition,
  getProviderDisplayName,
  getProviderSettings,
  getSystemProviders,
  hasProvider,
  isBuiltinProviderId,
  isProviderAvailableOnPlatform,
  projectProviderCatalog,
} from '@shared/providers'
export type { ModelEditValues } from '@shared/providers/model-config'
export {
  applyModelEdit,
  mergeReportedModels,
  NEW_MODEL_EDIT_VALUES,
  resolveProviderModelInfo,
  withConfirmedCapabilities,
} from '@shared/providers/model-config'
export { createAfetch, type FetchImplementation } from '@shared/request/request'
export type { Config, ProviderModelInfo, ProviderSettings, SessionSettings, Settings } from '@shared/types'
export type { ModelDependencies, OAuthAdapter, RequestAdapter, StorageAdapter } from '@shared/types/adapters'
export { ModelProviderEnum, ModelProviderType } from '@shared/types/provider'
export type { ModelFactoryOptions, ModelResolver } from './application/model'
export { ModelFactory } from './application/model'
