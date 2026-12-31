import { getProviderDefinition } from '@shared/providers/registry'
import { PROVIDER_CREDENTIAL_KEYS } from '../application/settings/export-projection'
import type { SettingsService } from '../application/settings/SettingsService'
import {
  decodePersistedSettings,
  encodePersistedSettings,
  type MCPServerConfig,
  mergeSettingsWithDefaults,
  migrateSettings,
  type ProviderSettings,
  SETTINGS_PERSIST_VERSION,
  type Settings,
  type SettingsHostDefaults,
} from '../domain/settings'

interface BackupSettingsHost extends SettingsHostDefaults {
  settings: Pick<SettingsService, 'getSettings' | 'replaceSettings'>
  write(value: unknown): Promise<void>
}

// Backups exported without credentials omit these values, and older backups wrote empty strings.
const isBlank = (value: unknown) =>
  value === undefined || value === null || (typeof value === 'string' && !value.trim())
const fill = <T>(imported: T, local: T): T => (isBlank(imported) ? local : imported)

function hasProviderCredentials(settings?: ProviderSettings): boolean {
  return PROVIDER_CREDENTIAL_KEYS.some((key) => !isBlank(settings?.[key]))
}

function providerCredentials(settings: ProviderSettings): ProviderSettings {
  const credentials: ProviderSettings = {}
  for (const key of [...PROVIDER_CREDENTIAL_KEYS, 'activeAuthMode'] as const) {
    if (!isBlank(settings[key])) Object.assign(credentials, { [key]: settings[key] })
  }
  return credentials
}

/** The request address, with empty values falling back to provider defaults as generation does. */
function providerAddress(settings?: ProviderSettings, defaults?: ProviderSettings): string {
  const value = (key: 'endpoint' | 'apiHost' | 'apiPath' | 'region') =>
    (settings?.[key] || defaults?.[key] || '').trim()
  return JSON.stringify([value('endpoint') || value('apiHost'), value('apiPath'), value('region')])
}

/** Local credentials are reused only for the same provider identity and request address. */
function canReuseProviderCredentials(id: string, imported: Settings, local: Settings): boolean {
  const builtin = getProviderDefinition(id)
  const previous = builtin ?? local.customProviders?.find((provider) => provider.id === id)
  const incoming = builtin ?? imported.customProviders?.find((provider) => provider.id === id)
  return (
    !!previous &&
    !!incoming &&
    previous.type === incoming.type &&
    providerAddress(local.providers?.[id], previous.defaultSettings) ===
      providerAddress(imported.providers?.[id], incoming.defaultSettings)
  )
}

function serverAddress({ transport }: MCPServerConfig): string {
  return JSON.stringify(
    transport.type === 'http' ? [transport.type, transport.url] : [transport.type, transport.command, transport.args]
  )
}

function restoreMcpCredentials(imported: Settings['mcp'], local: Settings['mcp']): Settings['mcp'] {
  const sameServers = new Set<string>()
  const servers = imported.servers.map((server) => {
    const previous = local.servers.find(({ id }) => id === server.id)
    if (!previous || serverAddress(previous) !== serverAddress(server)) return server
    sameServers.add(server.id)
    const { transport } = server
    if (transport.type === 'http' && previous.transport.type === 'http') {
      return { ...server, transport: { ...transport, headers: fill(transport.headers, previous.transport.headers) } }
    }
    if (transport.type === 'stdio' && previous.transport.type === 'stdio') {
      return { ...server, transport: { ...transport, env: fill(transport.env, previous.transport.env) } }
    }
    return server
  })
  const oauth = {
    ...Object.fromEntries(Object.entries(local.oauth ?? {}).filter(([id]) => sameServers.has(id))),
    ...imported.oauth,
  }
  return { ...imported, servers, oauth: Object.keys(oauth).length ? oauth : imported.oauth }
}

/** Refill credentials that the backup omitted, mirroring projectSettingsForExport without credentials. */
function restoreOmittedCredentials(imported: Settings, local: Settings): Settings {
  const providers = { ...imported.providers }
  for (const [id, previous] of Object.entries(local.providers ?? {})) {
    if (
      hasProviderCredentials(previous) &&
      !hasProviderCredentials(providers[id]) &&
      canReuseProviderCredentials(id, imported, local)
    ) {
      providers[id] = { ...providers[id], ...providerCredentials(previous) }
    }
  }
  const customProviders = imported.customProviders?.map((provider) => {
    const previous = local.customProviders?.find(({ id }) => id === provider.id)?.defaultSettings
    return previous &&
      hasProviderCredentials(previous) &&
      !hasProviderCredentials(provider.defaultSettings) &&
      canReuseProviderCredentials(provider.id, imported, local)
      ? { ...provider, defaultSettings: { ...provider.defaultSettings, ...providerCredentials(previous) } }
      : provider
  })
  const { webSearch, documentParser } = imported.extension
  return {
    ...imported,
    licenseKey: fill(imported.licenseKey, local.licenseKey),
    memorizedManualLicenseKey: fill(imported.memorizedManualLicenseKey, local.memorizedManualLicenseKey),
    lastSelectedLicenseByUser: fill(imported.lastSelectedLicenseByUser, local.lastSelectedLicenseByUser),
    vibedropPublishKey: fill(imported.vibedropPublishKey, local.vibedropPublishKey),
    providers,
    customProviders,
    extension: {
      ...imported.extension,
      webSearch: {
        ...webSearch,
        tavilyApiKey: fill(webSearch.tavilyApiKey, local.extension.webSearch.tavilyApiKey),
        bochaApiKey: fill(webSearch.bochaApiKey, local.extension.webSearch.bochaApiKey),
        contextDevApiKey: fill(webSearch.contextDevApiKey, local.extension.webSearch.contextDevApiKey),
        queritApiKey: fill(webSearch.queritApiKey, local.extension.webSearch.queritApiKey),
      },
      documentParser: documentParser && {
        ...documentParser,
        mineru: fill(documentParser.mineru, local.extension.documentParser?.mineru),
      },
    },
    mcp: restoreMcpCredentials(imported.mcp, local.mcp),
  }
}

/** Commit imported settings durably, then update the active service before processing more records. */
export async function commitBackupSettings(value: unknown, host: BackupSettingsHost): Promise<void> {
  const persisted = decodePersistedSettings(value)
  if (!persisted) throw new Error('Invalid backup settings')
  const imported =
    persisted.version === SETTINGS_PERSIST_VERSION
      ? mergeSettingsWithDefaults(persisted.settings)
      : migrateSettings(persisted.settings, persisted.version, host)
  const settings = restoreOmittedCredentials(imported, host.settings.getSettings())
  await host.write(encodePersistedSettings(settings))
  host.settings.replaceSettings(settings)
}
