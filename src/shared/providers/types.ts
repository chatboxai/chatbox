import type { ModelCapability } from '../models/capability-vocabulary'
import type { ModelInterface } from '../models/types'
import type { PlatformType } from '../platform'
import type { Config, ProviderModelInfo, ProviderSettings, SessionSettings, SessionType, Settings } from '../types'
import type { ModelDependencies } from '../types/adapters'
import type { ModelProviderType } from '../types/provider'

/**
 * Configuration for creating a model instance.
 * Contains all the information needed to instantiate a model class.
 */
export interface CreateModelConfig {
  /** Session-level settings (temperature, topP, etc.) */
  settings: SessionSettings
  /** Global application settings */
  globalSettings: Settings
  /** Application configuration (uuid, etc.) */
  config: Config
  /** Platform dependencies (fetch, request, etc.) */
  dependencies: ModelDependencies
  /** Provider-specific settings from globalSettings.providers[providerId] */
  providerSetting: ProviderSettings
  /** The API host, already formatted/trimmed */
  formattedApiHost: string
  /** The API path, resolved from providerSetting or defaults */
  formattedApiPath: string
  /** The selected model configuration */
  model: ProviderModelInfo
  /** The effective API key resolved from OAuth or manual apiKey, platform-aware */
  effectiveApiKey: string
}

/** Capability rules that belong to one provider, such as a service that never accepts tools or images. */
export interface ProviderModelCapabilityRules {
  /**
   * Adjusts the capabilities merged from saved, built-in and catalog facts. Capabilities the user set
   * replace this result. `model.capabilities` is still `undefined` when no source reported any; the
   * result must be stable when applied to its own output.
   */
  resolve?: (model: ProviderModelInfo, capabilities: ModelCapability[]) => ModelCapability[]
  /**
   * A contract of the provider's service that holds whatever the user set, applied last. The result
   * must be stable when applied to its own output.
   */
  enforce?: (model: ProviderModelInfo, capabilities: ModelCapability[]) => ModelCapability[]
}

/**
 * Definition of a provider that can be registered with the provider registry.
 * This consolidates all provider-related information in one place.
 */
export interface ProviderDefinition {
  /** Unique identifier for the provider (matches ModelProviderEnum value) */
  id: string
  /** Display name for the provider */
  name: string
  /** The underlying API type (OpenAI, Claude, Gemini, etc.) */
  type: ModelProviderType
  /** Platforms where this provider is available. Omit to make it available everywhere. */
  platforms?: PlatformType[]
  /** Optional description for the provider */
  description?: string
  /** Related URLs for the provider */
  urls?: {
    website?: string
    apiKey?: string
    docs?: string
    models?: string
  }
  /** Default settings for the provider */
  defaultSettings?: ProviderSettings
  /**
   * Controls whether the settings UI merges Chatbox's remote model manifest
   * with the provider's own model list. Use `provider-only` for platform
   * services whose model catalog is exclusively managed by the operating system.
   */
  modelListSource?: 'merged' | 'provider-only'
  /**
   * The provider ID on models.dev (e.g., 'openai', 'anthropic', 'google').
   * If set, models.dev data will be used to enrich model metadata and
   * provide fallback model lists when the provider API is unreachable.
   * Providers without this field skip models.dev integration entirely.
   */
  modelsDevProviderId?: string
  /**
   * Curated list of model IDs that should be shown by default for this provider.
   * These are the "known good" models. Models found in models.dev but not in
   * this list are treated as "discovered" and shown separately when the user
   * clicks Fetch Models (filtered by recent release_date).
   * Only meaningful when modelsDevProviderId is set.
   */
  curatedModelIds?: string[]
  /** Provider-specific capability rules, applied wherever model capabilities are resolved. */
  modelCapabilities?: ProviderModelCapabilityRules
  /**
   * Replays stored assistant reasoning as plain text on every turn. Declare it only for providers
   * whose request adapter sends reasoning history in a field the service accepts.
   */
  reasoningReplay?: 'plain-text'
  /**
   * Factory function to create a model instance.
   * This replaces the switch statement in getModel().
   */
  createModel: (config: CreateModelConfig) => ModelInterface
  /**
   * Get the display name for a model.
   * Used by the UI to show the model name in message headers.
   */
  getDisplayName?: (
    modelId: string,
    providerSettings?: ProviderSettings,
    sessionType?: SessionType
  ) => string | Promise<string>
}

/**
 * Input type for defineProvider - allows partial definition
 * with required fields only.
 */
export type ProviderDefinitionInput = Omit<ProviderDefinition, 'id'> & {
  id: string
}
