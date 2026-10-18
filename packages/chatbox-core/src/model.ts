/** React Native-safe model/provider entrypoint with explicit registry initialization. */
import '@shared/providers/builtin-registration'

export { createAfetch, type FetchImplementation } from '@shared/request/request'
export type { ModelInterface } from '@shared/models/types'
export { supportsModelToolUse, supportsModelVision } from '@shared/models/capabilities'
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
export { mergeReportedModels, resolveProviderModelInfo } from '@shared/providers/model-config'
export type { ProviderCatalogProjection, ProviderDefinition } from '@shared/providers'
export type { Config, ProviderModelInfo, ProviderSettings, SessionSettings, Settings } from '@shared/types'
export type { ModelDependencies, OAuthAdapter, RequestAdapter, StorageAdapter } from '@shared/types/adapters'
export { ModelProviderEnum, ModelProviderType } from '@shared/types/provider'
export type { ModelFactoryOptions, ModelResolver } from './application/model'
export { ModelFactory } from './application/model'
