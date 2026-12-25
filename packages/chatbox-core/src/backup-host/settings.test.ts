import { afterEach, describe, expect, it, vi } from 'vitest'
import '@shared/providers/definitions/openai'
import '@shared/providers/definitions/azure'
import '@shared/providers/definitions/bedrock'
import { ModelProviderType } from '@shared/types/provider'
import { SettingsService } from '../application/settings/SettingsService'
import { createDefaultSettings, encodePersistedSettings, SETTINGS_PERSIST_VERSION } from '../domain/settings'
import { validateBackupGlobal } from './globals'
import { commitBackupSettings } from './settings'

afterEach(() => vi.useRealTimers())

function setup() {
  let value: unknown = encodePersistedSettings(createDefaultSettings())
  let pending: ReturnType<typeof setTimeout> | undefined
  const settings = new SettingsService(
    {
      read: async () => value,
      write: async (next) => {
        clearTimeout(pending)
        pending = setTimeout(() => {
          value = next
        }, 500)
      },
      remove: async () => {
        value = null
      },
    },
    { isDesktopLike: true }
  )
  return {
    settings,
    read: () => value,
    write: async (next: unknown) => {
      value = next
    },
    isDesktopLike: true,
  }
}

const imported = {
  language: 'zh-Hans',
  providers: { openai: { apiKey: 'fixture-key', models: [{ modelId: 'fixture-model' }] } },
  memoryStateToken: 'imported-memory-state',
  __version: SETTINGS_PERSIST_VERSION,
}

describe('backup settings commit', () => {
  it.each([undefined, '', 'backup-key'])('handles a backup API key of %j at the same address', async (apiKey) => {
    vi.useFakeTimers()
    const host = setup()
    host.settings.updateSettings({
      providers: {
        openai: { apiKey: 'local-key', apiHost: 'https://api.openai.com', models: [{ modelId: 'local-model' }] },
      },
    })

    await commitBackupSettings({ ...imported, providers: { openai: { ...imported.providers.openai, apiKey } } }, host)

    const expected = { apiKey: apiKey || 'local-key', models: [{ modelId: 'fixture-model' }] }
    expect(host.settings.getSettings().providers?.openai).toEqual(expected)
    expect(host.read()).toMatchObject({ providers: { openai: expected } })
  })

  it('keeps a built-in key when its provider entry is absent and the default address still applies', async () => {
    vi.useFakeTimers()
    const host = setup()
    host.settings.updateSettings({ providers: { openai: { apiKey: 'local-key' } } })

    await commitBackupSettings({ language: 'zh-Hans', __version: SETTINGS_PERSIST_VERSION }, host)

    expect(host.settings.getSettings().providers).toEqual({ openai: { apiKey: 'local-key' } })
  })

  it('does not reuse credentials when a provider address, path, or region changes', async () => {
    vi.useFakeTimers()
    const host = setup()
    const custom = { id: 'custom', name: 'Custom', type: ModelProviderType.OpenAI, isCustom: true as const }
    host.settings.updateSettings({
      providers: {
        openai: { apiKey: 'openai-key', apiHost: 'https://proxy.example.test/v1' },
        azure: { apiKey: 'azure-key', endpoint: 'https://first.openai.azure.com' },
        bedrock: { accessKey: 'bedrock-id', secretKey: 'bedrock-key', region: 'us-west-2' },
        custom: { apiKey: 'custom-key', apiPath: '/chat/completions' },
      },
      customProviders: [{ ...custom, defaultSettings: { apiHost: 'https://custom.example.test' } }],
    })

    const providers = {
      openai: {},
      azure: { endpoint: 'https://second.openai.azure.com' },
      bedrock: { region: 'us-east-1' },
      custom: { apiPath: '/other/chat/completions' },
    }
    await commitBackupSettings(
      { ...imported, providers, customProviders: host.settings.getSettings().customProviders },
      host
    )

    expect(host.settings.getSettings().providers).toEqual(providers)
  })

  it('keeps custom provider credentials only for the same identity and effective address', async () => {
    vi.useFakeTimers()
    const host = setup()
    const custom = { name: 'Custom', type: ModelProviderType.OpenAI, isCustom: true as const }
    const local = ['same', 'changed', 'removed', 'protocol'].map((id) => ({
      ...custom,
      id,
      defaultSettings: { apiHost: `https://${id}.example.test`, apiKey: `${id}-default-key` },
    }))
    host.settings.updateSettings({
      customProviders: local,
      providers: Object.fromEntries(local.map(({ id }) => [id, { apiKey: `${id}-key` }])),
    })
    const customProviders = [
      { ...custom, id: 'same', name: 'Renamed', defaultSettings: { apiHost: 'https://same.example.test' } },
      { ...custom, id: 'changed', defaultSettings: { apiHost: 'https://new.example.test' } },
      {
        ...custom,
        id: 'protocol',
        type: ModelProviderType.Claude,
        defaultSettings: { apiHost: 'https://protocol.example.test' },
      },
    ]

    await commitBackupSettings({ ...imported, providers: {}, customProviders }, host)

    expect(host.settings.getSettings().providers).toEqual({ same: { apiKey: 'same-key' } })
    expect(host.settings.getSettings().customProviders).toEqual([
      { ...customProviders[0], defaultSettings: { apiHost: 'https://same.example.test', apiKey: 'same-default-key' } },
      ...customProviders.slice(1),
    ])
  })

  it('drops a custom default key when the imported host override changes the address', async () => {
    vi.useFakeTimers()
    const host = setup()
    const custom = { id: 'custom', name: 'Custom', type: ModelProviderType.OpenAI, isCustom: true as const }
    const apiHost = 'https://default.example.test'
    host.settings.updateSettings({
      customProviders: [{ ...custom, defaultSettings: { apiHost, apiKey: 'local-key' } }],
    })

    const customProviders = [{ ...custom, defaultSettings: { apiHost } }]
    await commitBackupSettings(
      { ...imported, customProviders, providers: { custom: { apiHost: 'https://override.example.test' } } },
      host
    )

    expect(host.settings.getSettings().customProviders).toEqual(customProviders)
  })

  it.each([{}, { accessKey: 'backup-access' }])(
    'keeps Bedrock credentials together when the backup contains %j',
    async (bedrock) => {
      vi.useFakeTimers()
      const host = setup()
      const local = { accessKey: 'local-access', secretKey: 'local-secret', sessionToken: 'local-token' }
      host.settings.updateSettings({ providers: { bedrock: local } })

      await commitBackupSettings({ ...imported, providers: { bedrock } }, host)

      expect(host.settings.getSettings().providers?.bedrock).toEqual(bedrock.accessKey ? bedrock : local)
    }
  )

  it('keeps a local OAuth credential and its active mode when the backup omits both', async () => {
    vi.useFakeTimers()
    const host = setup()
    const local = { activeAuthMode: 'oauth' as const, oauth: { accessToken: 'local-token' } }
    host.settings.updateSettings({ providers: { openai: local } })

    await commitBackupSettings({ ...imported, providers: { openai: {} } }, host)

    expect(host.settings.getSettings().providers?.openai).toEqual(local)
  })

  it('keeps license, publishing, search, and document parser credentials the backup omits', async () => {
    vi.useFakeTimers()
    const host = setup()
    const local = {
      licenseKey: 'local-license',
      memorizedManualLicenseKey: 'local-manual-license',
      lastSelectedLicenseByUser: { user: 'local-license' },
      vibedropPublishKey: { email: 'qa@example.test', key: 'local-publish-key' },
    }
    const { extension } = host.settings.getSettings()
    host.settings.updateSettings({
      ...local,
      extension: {
        ...extension,
        webSearch: {
          ...extension.webSearch,
          tavilyApiKey: 'local-tavily',
          bochaApiKey: 'local-bocha',
          serpapiApiKey: 'local-serpapi',
        },
        documentParser: { type: 'mineru', mineru: { apiToken: 'local-mineru' } },
      },
    })

    await commitBackupSettings(
      {
        ...imported,
        extension: {
          webSearch: { provider: 'serpapi', bochaApiKey: 'backup-bocha', serpapiEngine: 'google_scholar' },
          documentParser: { type: 'mineru' },
        },
      },
      host
    )

    const settings = host.settings.getSettings()
    expect(settings).toMatchObject(local)
    expect(settings.extension.webSearch).toMatchObject({
      provider: 'serpapi',
      tavilyApiKey: 'local-tavily',
      bochaApiKey: 'backup-bocha',
      serpapiApiKey: 'local-serpapi',
      serpapiEngine: 'google_scholar',
    })
    expect(settings.extension.documentParser).toEqual({ type: 'mineru', mineru: { apiToken: 'local-mineru' } })
  })

  it('keeps MCP authentication only for servers with the same command or URL', async () => {
    vi.useFakeTimers()
    const host = setup()
    const http = (id: string, url: string, headers?: Record<string, string>) => ({
      id,
      name: id,
      enabled: true,
      transport: { type: 'http' as const, url, headers },
    })
    const stdio = (command: string, env?: Record<string, string>) => ({
      id: 'local',
      name: 'local',
      enabled: true,
      transport: { type: 'stdio' as const, command, args: [], env },
    })
    const tokens = (token: string) => ({ tokens: { access_token: token } })
    host.settings.updateSettings({
      mcp: {
        servers: [
          http('remote', 'https://mcp.example.test', { Authorization: 'Bearer remote' }),
          http('moved', 'https://old.example.test', { Authorization: 'Bearer moved' }),
          stdio('server', { TOKEN: 'local' }),
        ],
        enabledBuiltinServers: [],
        oauth: { remote: tokens('remote'), moved: tokens('moved') },
      },
    })

    const servers = [
      http('remote', 'https://mcp.example.test'),
      http('moved', 'https://new.example.test'),
      stdio('server'),
    ]
    await commitBackupSettings({ ...imported, mcp: { servers, enabledBuiltinServers: [] } }, host)

    expect(host.settings.getSettings().mcp).toEqual({
      servers: [
        http('remote', 'https://mcp.example.test', { Authorization: 'Bearer remote' }),
        servers[1],
        stdio('server', { TOKEN: 'local' }),
      ],
      enabledBuiltinServers: [],
      oauth: { remote: tokens('remote') },
    })
  })

  it('keeps imported providers when a startup update runs while conversations are still importing', async () => {
    vi.useFakeTimers()
    const host = setup()
    await host.settings.hydrate()
    setTimeout(() => host.settings.updateSettings({ languageInited: true }), 2000)

    await commitBackupSettings(imported, host)
    expect(host.settings.getSettings()).toMatchObject({ providers: imported.providers })
    expect(host.read()).toMatchObject(imported)

    // Conversation processing can continue after this global item has committed.
    await vi.advanceTimersByTimeAsync(2500)
    await host.settings.flushPersistence()
    expect(host.read()).toMatchObject({ ...imported, languageInited: true })
    expect(host.settings.getSettings()).toMatchObject({ providers: imported.providers, languageInited: true })
  })

  it('publishes the snapshot after direct persistence completes', async () => {
    vi.useFakeTimers()
    const host = setup()
    let resolve: (() => void) | undefined
    const write = vi.fn(
      () =>
        new Promise<void>((done) => {
          resolve = done
        })
    )
    let finished = false
    const task = commitBackupSettings(imported, { ...host, write }).then(() => {
      finished = true
    })
    const previous = host.settings.getSettings()
    await vi.advanceTimersByTimeAsync(500)
    expect(finished).toBe(false)
    expect(host.settings.getSettings()).toBe(previous)
    expect(write).toHaveBeenCalledWith(expect.objectContaining(imported))
    resolve?.()
    await task
    expect(finished).toBe(true)
    expect(host.settings.getSettings().providers).toEqual(imported.providers)
  })

  it('keeps the snapshot and normal persistence untouched when the direct write fails', async () => {
    vi.useFakeTimers()
    const host = setup(),
      previous = host.settings.getSettings(),
      stored = host.read()
    await expect(
      commitBackupSettings(imported, {
        ...host,
        write: async () => {
          throw new Error('Storage unavailable')
        },
      })
    ).rejects.toThrow('Storage unavailable')
    await host.settings.flushPersistence()
    await vi.advanceTimersByTimeAsync(500)
    expect(host.settings.getSettings()).toBe(previous)
    expect(host.read()).toBe(stored)
  })

  it('applies settings migrations and mobile defaults before publishing', async () => {
    vi.useFakeTimers()
    const host = setup()
    await commitBackupSettings(
      { ...imported, __version: 0, licenseKey: 'fixture-license', extension: { documentParser: { type: 'none' } } },
      { ...host, isDesktopLike: false }
    )
    expect(host.settings.getSettings()).toMatchObject({
      licenseActivationMethod: 'manual',
      memorizedManualLicenseKey: 'fixture-license',
      extension: { documentParser: { type: 'chatbox-ai' } },
    })
    expect(host.read()).toMatchObject({ __version: SETTINGS_PERSIST_VERSION, providers: imported.providers })
  })

  it.each([
    ['left', 8, 'classic'],
    ['bubble', 8, 'bubble'],
    [undefined, 8, 'bubble'],
    ['classic', SETTINGS_PERSIST_VERSION, 'classic'],
  ] as const)('imports a %s message layout from version %i as %s', async (messageLayout, __version, expected) => {
    vi.useFakeTimers()
    const host = setup()
    const record = { ...imported, __version, ...(messageLayout ? { messageLayout } : {}) }
    expect(() =>
      validateBackupGlobal({ type: 'global', category: 'settings', id: 'settings', value: record })
    ).not.toThrow()
    await commitBackupSettings(record, host)
    expect(host.settings.getSettings().messageLayout).toBe(expected)
    expect(host.read()).toMatchObject({ messageLayout: expected })
  })

  it.each([8, SETTINGS_PERSIST_VERSION])(
    'drops an unknown message layout from a version %i backup and keeps the rest of the settings',
    async (__version) => {
      vi.useFakeTimers()
      const host = setup()
      const record = { ...imported, __version, messageLayout: 'grid' }
      expect(() =>
        validateBackupGlobal({ type: 'global', category: 'settings', id: 'settings', value: record })
      ).not.toThrow()
      await commitBackupSettings(record, host)
      expect(host.settings.getSettings()).toMatchObject({ language: 'zh-Hans', providers: imported.providers })
      expect(host.settings.getSettings().messageLayout).toBeUndefined()
    }
  )

  it.each([
    [true, true],
    [false, false],
    ['x', true],
  ])('imports a backup carrying showModelName=%s as %s', async (showModelName, expected) => {
    vi.useFakeTimers()
    const host = setup()
    for (const __version of [8, SETTINGS_PERSIST_VERSION]) {
      const record = { ...imported, __version, showModelName }
      expect(() =>
        validateBackupGlobal({ type: 'global', category: 'settings', id: 'settings', value: record })
      ).not.toThrow()
      await commitBackupSettings(record, host)
      expect(host.settings.getSettings()).toMatchObject({ language: 'zh-Hans', providers: imported.providers })
      expect(host.settings.getSettings().showModelName).toBe(expected)
      expect(host.read()).toMatchObject({ showModelName: expected })
    }
  })

  it('still rejects the whole settings record for other invalid fields', () => {
    expect(() =>
      validateBackupGlobal({
        type: 'global',
        category: 'settings',
        id: 'settings',
        value: { ...imported, messageLayout: 'grid', language: 'not-a-language' },
      })
    ).toThrow()
  })

  it('rejects invalid input before changing the active snapshot', async () => {
    vi.useFakeTimers()
    const host = setup(),
      write = vi.fn(host.write),
      before = host.settings.getSettings()
    await expect(commitBackupSettings(null, { ...host, write })).rejects.toThrow('Invalid backup settings')
    expect(write).not.toHaveBeenCalled()
    expect(host.settings.getSettings()).toBe(before)
  })
})
