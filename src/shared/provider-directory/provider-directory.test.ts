import { buildImportedProviderSettingsUpdate } from '@shared/providers/import-provider-settings'
import { ModelProviderType } from '@shared/types'
import { describe, expect, it } from 'vitest'
import { isCustomProviderBlankForDirectoryFill } from './fill'
import { directoryCollectingSiteFixture, directoryListFixture, directorySiteFixture } from './fixtures'
import {
  directoryMetricsNotice,
  directoryModelMetricRows,
  directoryRequests,
  directoryUsers,
  formatDirectoryModelMetrics,
} from './format'
import {
  buildDirectoryApplyToCustomProviderUpdate,
  buildDirectoryImportUpdate,
  buildDirectoryProviderConfig,
  findDirectoryProvider,
} from './import'
import { extractMatchableDirectoryHost } from './match'
import { DirectoryListSchema, DirectorySiteDetailSchema, DirectorySiteMatchSchema } from './schema'
import { filterDirectorySites } from './search'

describe('provider directory schema', () => {
  it('parses the list and drops entries the client cannot use', () => {
    const parsed = DirectoryListSchema.parse({
      ...directoryListFixture,
      sites: [
        ...directoryListFixture.sites,
        { id: 40, name: 'X', primary_api_style: 'cohere', endpoints: [], metrics: null },
        {
          id: 'not-a-number',
          name: 'Z',
          primary_api_style: 'openai',
          endpoints: [{ api_style: 'openai', api_host: 'https://z.example', models: [] }],
        },
        {
          id: 41,
          name: 'Y',
          primary_api_style: 'claude',
          endpoints: [{ api_style: 'openai', api_host: 'https://y.example', models: [] }],
        },
        {
          id: 42,
          name: 'Numeric',
          primary_api_style: 'openai',
          endpoints: [
            { api_style: 'openai', api_host: 'https://n.example', models: [{ model_id: 'm' }, { model_id: '' }] },
            { api_style: 'bedrock', api_host: 'https://n.example', models: [] },
          ],
          metrics: { status: 'surprising', users_7d: 'many', requests_7d: 3 },
        },
      ],
    })
    expect(parsed.sites.map((site) => site.id)).toEqual(['1', '2', '3', '4', '42'])
    const numeric = parsed.sites[4]
    expect(numeric.endpoints).toEqual([{ api_style: 'openai', api_host: 'https://n.example', api_path: undefined }])
    expect(numeric.metrics).toEqual({ status: 'insufficient', users_7d: null, requests_7d: 3 })
  })

  it('keeps valid endpoint models in the site detail', () => {
    const parsed = DirectorySiteDetailSchema.parse({
      ...directorySiteFixture,
      endpoints: [
        { api_style: 'openai', api_host: 'https://n.example', models: [{ model_id: 'm' }, { model_id: '' }] },
        { api_style: 'bedrock', api_host: 'https://n.example', models: [] },
      ],
    })
    expect(parsed.endpoints).toHaveLength(1)
    expect(parsed.endpoints[0].models.map((model) => model.model_id)).toEqual(['m'])
  })

  it('keeps only http(s) links for the website, API key and docs buttons', () => {
    const site = (links: Record<string, string>) =>
      DirectorySiteDetailSchema.parse({ ...directorySiteFixture, ...links })
    const unsafe = site({
      website_url: 'file:///etc/passwd',
      api_key_url: 'javascript:alert(1)',
      docs_url: 'vscode://extension/install',
    })
    expect([unsafe.website_url, unsafe.api_key_url, unsafe.docs_url]).toEqual([undefined, undefined, undefined])
    const spoofed = site({ website_url: 'https://relay.example.com@evil.example/', docs_url: 'https:/missing-slash' })
    expect([spoofed.website_url, spoofed.docs_url]).toEqual([undefined, undefined])
    const web = site({ website_url: ' HTTPS://relay.example.com ', docs_url: 'http://relay.example.com/docs?a=1#b' })
    expect([web.website_url, web.docs_url]).toEqual([
      'HTTPS://relay.example.com',
      'http://relay.example.com/docs?a=1#b',
    ])
  })

  it('keeps null model metrics as null', () => {
    const parsed = DirectorySiteDetailSchema.parse(directorySiteFixture)
    expect(parsed.models[1]).toMatchObject({ model_id: 'deepseek-v4', success_rate: null, ttft_p50_ms: null })
    expect(parsed.models[0].success_rate_ci).toEqual([0.985, 0.989])
  })

  it('parses a collecting site with null counts and null model metrics', () => {
    const parsed = DirectorySiteDetailSchema.parse(directoryCollectingSiteFixture)
    expect(parsed.metrics).toEqual({ status: 'collecting', users_7d: null, requests_7d: null })
    expect(parsed.models[0]).toMatchObject({ model_id: 'claude-sonnet-5', requests: null, samples: null })
  })
})

describe('provider directory counts', () => {
  const [ok, insufficient, review, collecting] = DirectoryListSchema.parse(directoryListFixture).sites
  it('shows the user count below the threshold as below-threshold', () => {
    expect(directoryUsers(ok.metrics)).toEqual({ kind: 'value', value: 1240 })
    expect(directoryUsers(insufficient.metrics)).toEqual({ kind: 'below-threshold' })
    expect(directoryRequests(insufficient.metrics)).toEqual({ kind: 'unavailable' })
    expect(directoryMetricsNotice(ok.metrics)).toBeNull()
    expect(directoryMetricsNotice(insufficient.metrics)).toBeNull()
  })

  it('hides every number while the listing is under review', () => {
    expect(directoryMetricsNotice(review.metrics)).toBe('under_review')
    expect(directoryUsers(review.metrics)).toEqual({ kind: 'unavailable' })
    expect(directoryRequests(review.metrics)).toEqual({ kind: 'unavailable' })
  })

  it('hides every number, including "< 20", while data is being collected', () => {
    expect(directoryMetricsNotice(collecting.metrics)).toBe('collecting')
    expect(directoryUsers(collecting.metrics)).toEqual({ kind: 'unavailable' })
    expect(directoryRequests(collecting.metrics)).toEqual({ kind: 'unavailable' })
  })
})

describe('directory model metrics', () => {
  it('lists models primary format first and formats the available values', () => {
    const detail = DirectorySiteDetailSchema.parse(directorySiteFixture)
    const rows = directoryModelMetricRows(detail, detail.models)
    expect(rows.map((row) => row.modelId)).toEqual(['gpt-6.2', 'deepseek-v4', 'claude-opus-5'])
    expect(formatDirectoryModelMetrics(rows[0].metrics, 'en')).toEqual({
      ttft: '820 ms / 2.4 s',
      successRate: '98.7%',
      errorRate: '1.3%',
      speed: '62.4 tok/s',
    })
    expect(formatDirectoryModelMetrics(rows[1].metrics, 'en')).toEqual({
      ttft: null,
      successRate: null,
      errorRate: null,
      speed: null,
    })
    expect(formatDirectoryModelMetrics(rows[2].metrics, 'en').ttft).toBe('1.4 s / —')
  })
})

describe('directory import', () => {
  const site = DirectorySiteDetailSchema.parse(directorySiteFixture)
  const singleHostSite = DirectorySiteDetailSchema.parse({
    ...directorySiteFixture,
    endpoints: directorySiteFixture.endpoints.map((endpoint) => ({
      ...endpoint,
      api_host: 'https://api.relay.example.com',
    })),
  })

  it('fills type, endpoints, models in listed order, urls, icon and listing id', () => {
    const config = buildDirectoryProviderConfig(site, { id: 'custom-provider-1' })
    expect(config).toMatchObject({
      id: 'custom-provider-1',
      name: 'Example Relay',
      type: ModelProviderType.OpenAI,
      isCustom: true,
      iconUrl: 'https://assets.chatboxai.app/provider-sites/1/relay.png',
      urls: {
        website: 'https://relay.example.com',
        apiKey: 'https://relay.example.com/keys',
        docs: 'https://relay.example.com/docs',
      },
      directoryListingId: '1',
      apiHost: 'https://api.relay.example.com',
      apiPath: '/v1/chat/completions',
      apiKey: '',
      endpoints: { claude: { apiHost: 'https://claude.relay.example.com' } },
    })
    expect(config.models).toEqual([
      {
        modelId: 'gpt-6.2',
        type: 'chat',
        capabilities: ['vision', 'tool_use', 'reasoning'],
        contextWindow: 400000,
        maxOutput: 128000,
      },
      { modelId: 'deepseek-v4', type: 'chat', capabilities: ['tool_use'] },
      {
        modelId: 'claude-opus-5',
        type: 'chat',
        capabilities: ['vision', 'tool_use', 'reasoning'],
        contextWindow: 1000000,
        apiStyle: 'anthropic',
      },
    ])
  })

  it('writes scheme-less directory hosts as absolute URLs', () => {
    const bareHostSite = DirectorySiteDetailSchema.parse({
      ...directorySiteFixture,
      endpoints: directorySiteFixture.endpoints.map((endpoint) => ({ ...endpoint, api_host: 'relay.example.com' })),
    })
    const config = buildDirectoryProviderConfig(bareHostSite, { id: 'custom-provider-1' })
    expect(config.apiHost).toBe('https://relay.example.com')
    expect(config.endpoints).toEqual({ claude: { apiHost: 'https://relay.example.com' } })
  })

  it('creates a custom provider through the shared import update', () => {
    const update = buildImportedProviderSettingsUpdate({
      importedConfig: buildDirectoryProviderConfig(site, { id: 'custom-provider-1' }),
      existingProvider: null,
      providers: {},
      customProviders: [],
    })
    expect(update.customProviders).toEqual([
      {
        id: 'custom-provider-1',
        name: 'Example Relay',
        type: ModelProviderType.OpenAI,
        iconUrl: 'https://assets.chatboxai.app/provider-sites/1/relay.png',
        urls: {
          website: 'https://relay.example.com',
          apiKey: 'https://relay.example.com/keys',
          docs: 'https://relay.example.com/docs',
        },
        isCustom: true,
        directoryListingId: '1',
      },
    ])
    expect(update.providers?.['custom-provider-1']).toMatchObject({
      apiHost: 'https://api.relay.example.com',
      apiPath: '/v1/chat/completions',
      apiKey: '',
      endpoints: { claude: { apiHost: 'https://claude.relay.example.com' } },
    })
  })

  it('creates a new provider or updates the one imported from the same listing', () => {
    const created = buildDirectoryImportUpdate({
      site,
      settings: { providers: {}, customProviders: [] },
      newProviderId: 'custom-provider-new',
      mode: 'replace',
    })
    expect(created.isUpdate).toBe(false)
    expect(created.providerId).toBe('custom-provider-new')
    expect(created.update.customProviders?.[0]).toMatchObject({ id: 'custom-provider-new', directoryListingId: '1' })

    const updated = buildDirectoryImportUpdate({
      site: singleHostSite,
      settings: {
        providers: { 'custom-provider-1': { apiKey: 'sk-mine', apiHost: 'https://api.relay.example.com' } },
        customProviders: [
          {
            id: 'custom-provider-1',
            name: 'Old',
            type: ModelProviderType.OpenAI,
            isCustom: true,
            directoryListingId: '1',
          },
        ],
      },
      newProviderId: 'custom-provider-new',
      mode: 'replace',
    })
    expect(updated.isUpdate).toBe(true)
    expect(updated.providerId).toBe('custom-provider-1')
    expect(updated.update.customProviders).toHaveLength(1)
    expect(updated.update.providers?.['custom-provider-1']).toMatchObject({
      apiKey: 'sk-mine',
      apiHost: 'https://api.relay.example.com',
    })
  })

  it('always creates a separate provider in new-import mode with the current API key and endpoints', () => {
    const result = buildDirectoryImportUpdate({
      site: singleHostSite,
      settings: {
        providers: { 'custom-provider-1': { apiKey: 'sk-mine', apiHost: 'https://api.relay.example.com' } },
        customProviders: [
          {
            id: 'custom-provider-1',
            name: 'Old',
            type: ModelProviderType.Claude,
            isCustom: true,
            directoryListingId: '1',
          },
        ],
      },
      newProviderId: 'custom-provider-new',
      mode: 'new',
      apiKeyFromProviderId: 'custom-provider-1',
    })
    expect(result.isUpdate).toBe(false)
    expect(result.providerId).toBe('custom-provider-new')
    expect(result.update.customProviders).toHaveLength(2)
    expect(result.update.customProviders?.[0]).toMatchObject({
      id: 'custom-provider-1',
      name: 'Old',
      type: ModelProviderType.Claude,
      directoryListingId: '1',
    })
    expect(result.update.providers?.['custom-provider-1']).toEqual({
      apiKey: 'sk-mine',
      apiHost: 'https://api.relay.example.com',
    })
    expect(result.update.providers?.['custom-provider-new']).toMatchObject({
      apiKey: 'sk-mine',
      apiHost: 'https://api.relay.example.com',
      apiPath: '/v1/chat/completions',
      endpoints: { claude: { apiHost: 'https://api.relay.example.com' } },
    })
    const createdModels = result.update.providers?.['custom-provider-new']?.models
    expect(createdModels).toHaveLength(3)
    expect(createdModels?.find((model) => model.modelId === 'claude-opus-5')).toMatchObject({ apiStyle: 'anthropic' })
    expect(createdModels?.find((model) => model.modelId === 'gpt-6.2')?.apiStyle).toBeUndefined()
  })

  it('leaves the new provider without an API key when no source provider is given', () => {
    const result = buildDirectoryImportUpdate({
      site,
      settings: { providers: {}, customProviders: [] },
      newProviderId: 'custom-provider-new',
      mode: 'new',
    })
    expect(result.update.providers?.['custom-provider-new']).toMatchObject({ apiKey: '' })
  })

  it('updates an imported provider in place and keeps the API key', () => {
    const customProviders = [
      {
        id: 'custom-provider-1',
        name: 'Old',
        type: ModelProviderType.OpenAI,
        isCustom: true as const,
        directoryListingId: '1',
      },
    ]
    const existing = findDirectoryProvider(customProviders, '1')
    expect(existing?.id).toBe('custom-provider-1')
    const providers = { 'custom-provider-1': { apiKey: 'sk-mine', apiHost: 'https://old.example' } }
    const update = buildImportedProviderSettingsUpdate({
      importedConfig: buildDirectoryProviderConfig(site, { id: 'custom-provider-1', apiKey: 'sk-mine' }),
      existingProvider: existing ? { ...existing, ...providers['custom-provider-1'] } : null,
      providers,
      customProviders,
    })
    expect(update.customProviders).toHaveLength(1)
    expect(update.customProviders?.[0]).toMatchObject({ name: 'Example Relay', directoryListingId: '1' })
    expect(update.providers?.['custom-provider-1']).toMatchObject({
      apiKey: 'sk-mine',
      apiHost: 'https://api.relay.example.com',
    })
  })
})

describe('directory fill blank check', () => {
  const site = DirectorySiteDetailSchema.parse(directorySiteFixture)
  const blank = {
    apiHost: undefined,
    apiPath: undefined,
    models: undefined,
    endpoints: undefined,
    site,
  }

  it('treats a provider with no models, path, endpoints or custom host path as blank', () => {
    expect(isCustomProviderBlankForDirectoryFill(blank)).toBe(true)
    expect(isCustomProviderBlankForDirectoryFill({ ...blank, apiHost: 'https://api.example.com' })).toBe(true)
    expect(isCustomProviderBlankForDirectoryFill({ ...blank, apiHost: 'https://api.example.com/' })).toBe(true)
    expect(isCustomProviderBlankForDirectoryFill({ ...blank, apiHost: 'https://api.example.com/v1' })).toBe(true)
    expect(isCustomProviderBlankForDirectoryFill({ ...blank, apiHost: 'https://api.example.com/v1/' })).toBe(true)
    expect(isCustomProviderBlankForDirectoryFill({ ...blank, apiHost: 'api.example.com/v1beta' })).toBe(true)
    expect(isCustomProviderBlankForDirectoryFill({ ...blank, apiHost: 'https://api.example.com/v1/messages' })).toBe(
      true
    )
    expect(isCustomProviderBlankForDirectoryFill({ ...blank, apiHost: 'https://api.example.com/v1/responses' })).toBe(
      true
    )
    expect(
      isCustomProviderBlankForDirectoryFill({ ...blank, apiHost: 'https://api.example.com/v1/chat/completions' })
    ).toBe(true)
  })

  it('accepts a host path that matches the matched site endpoint path', () => {
    const customSite = {
      endpoints: [{ api_style: 'openai' as const, api_host: 'https://api.example.com', api_path: '/api/openai' }],
    }
    expect(
      isCustomProviderBlankForDirectoryFill({
        ...blank,
        site: customSite,
        apiHost: 'https://api.example.com/api/openai/',
        apiPath: undefined,
        models: undefined,
        endpoints: undefined,
      })
    ).toBe(true)
    expect(
      isCustomProviderBlankForDirectoryFill({
        ...blank,
        site: customSite,
        apiHost: 'https://api.example.com/custom/v1',
        apiPath: undefined,
        models: undefined,
        endpoints: undefined,
      })
    ).toBe(false)
  })

  it('does not take a custom host path from an endpoint on another host', () => {
    const multiHostSite = {
      endpoints: [
        { api_style: 'openai' as const, api_host: 'https://a.example.com', api_path: '/v1' },
        { api_style: 'claude' as const, api_host: 'https://b.example.com', api_path: '/tenant' },
      ],
    }
    expect(
      isCustomProviderBlankForDirectoryFill({
        ...blank,
        site: multiHostSite,
        apiHost: 'https://a.example.com/tenant',
        apiPath: undefined,
        models: undefined,
        endpoints: undefined,
      })
    ).toBe(false)
    expect(
      isCustomProviderBlankForDirectoryFill({
        ...blank,
        site: multiHostSite,
        apiHost: 'https://b.example.com/tenant',
        apiPath: undefined,
        models: undefined,
        endpoints: undefined,
      })
    ).toBe(true)
  })

  it('rejects a provider that already has models, an API path, endpoint settings or a custom host path', () => {
    expect(isCustomProviderBlankForDirectoryFill({ ...blank, models: [{ modelId: 'gpt-4o', type: 'chat' }] })).toBe(
      false
    )
    expect(isCustomProviderBlankForDirectoryFill({ ...blank, apiPath: '/v1/chat/completions' })).toBe(false)
    expect(
      isCustomProviderBlankForDirectoryFill({
        ...blank,
        endpoints: { claude: { apiHost: 'https://claude.example.com' } },
      })
    ).toBe(false)
    expect(
      isCustomProviderBlankForDirectoryFill({
        ...blank,
        endpoints: { claude: { apiPath: '/v1/messages' } },
      })
    ).toBe(false)
    expect(
      isCustomProviderBlankForDirectoryFill({
        ...blank,
        endpoints: { claude: { apiHost: '  ', apiPath: '  ' } },
      })
    ).toBe(true)
    expect(isCustomProviderBlankForDirectoryFill({ ...blank, apiHost: 'https://api.example.com/custom/chat' })).toBe(
      false
    )
  })
})

describe('directory site search', () => {
  const { sites } = DirectoryListSchema.parse(directoryListFixture)
  const names = (search: string) => filterDirectorySites(sites, search).map((site) => site.name)

  it('matches name and description case-insensitively', () => {
    expect(names(' GATEWAY ')).toEqual(['Small Gateway'])
    expect(names('')).toHaveLength(sites.length)
  })

  it('matches any endpoint API host', () => {
    expect(names('claude.relay.example.com')).toEqual(['Example Relay'])
    expect(names('https://g.small.example')).toEqual(['Small Gateway'])
    expect(names('no-such-host.example')).toEqual([])
  })
})

describe('directory host matching and custom provider auto-fill', () => {
  const site = DirectorySiteDetailSchema.parse(directorySiteFixture)
  const singleHostSite = DirectorySiteDetailSchema.parse({
    ...directorySiteFixture,
    endpoints: directorySiteFixture.endpoints.map((endpoint) => ({
      ...endpoint,
      api_host: 'https://api.relay.example.com',
    })),
  })

  it('extracts normalized public domain hosts and rejects invalid or local inputs', () => {
    expect(extractMatchableDirectoryHost('https://API.Relay.Example.com:8443/v1/chat/completions?foo=1')).toBe(
      'api.relay.example.com'
    )
    expect(extractMatchableDirectoryHost('  relay.example.com/v1  ')).toBe('relay.example.com')
    expect(extractMatchableDirectoryHost('http://xn--fsq.xn--0zwm56d')).toBe('xn--fsq.xn--0zwm56d')
    expect(extractMatchableDirectoryHost('')).toBeNull()
    expect(extractMatchableDirectoryHost('api')).toBeNull()
    expect(extractMatchableDirectoryHost('localhost')).toBeNull()
    expect(extractMatchableDirectoryHost('http://api.local:8080')).toBeNull()
    expect(extractMatchableDirectoryHost(' http://127.0.0.1:11434')).toBeNull()
    expect(extractMatchableDirectoryHost('http://[::1]:8080')).toBeNull()
    expect(extractMatchableDirectoryHost('https://1-2-3-4.nip.io')).toBeNull()
    expect(extractMatchableDirectoryHost('https://api.192.168.1.10.nip.io')).toBeNull()
    expect(extractMatchableDirectoryHost('https://ec2-203-0-113-42.compute-1.amazonaws.com')).toBeNull()
    expect(extractMatchableDirectoryHost('https://api-192-168-1-20.nip.io')).toBeNull()
    expect(extractMatchableDirectoryHost('https://api-192.168.1.20.nip.io')).toBeNull()
    expect(extractMatchableDirectoryHost('https://192-168.1-20.example.com')).toBeNull()
    expect(extractMatchableDirectoryHost('https://relay-1-2-3-4.example.com')).toBeNull()
    expect(extractMatchableDirectoryHost('https://relay-300-12-34-56.example.com')).toBe(
      'relay-300-12-34-56.example.com'
    )
    expect(extractMatchableDirectoryHost('ftp://api.example.com')).toBeNull()
    expect(extractMatchableDirectoryHost('https://api.example.com extra')).toBeNull()
  })

  it('parses DirectorySiteMatchSchema as a site detail with nullable and lenient sites', () => {
    const matched = DirectorySiteMatchSchema.parse({ site: directorySiteFixture })
    expect(matched.site?.id).toBe('1')
    expect(matched.site?.endpoints.map((endpoint) => endpoint.models.map((model) => model.model_id))).toEqual([
      ['gpt-6.2', 'deepseek-v4'],
      ['claude-opus-5', 'gpt-6.2'],
    ])
    expect(matched.site?.models.map((model) => model.model_id)).toEqual(['gpt-6.2', 'deepseek-v4', 'claude-opus-5'])
    expect(DirectorySiteMatchSchema.parse({ site: null }).site).toBeNull()
    expect(DirectorySiteMatchSchema.parse({ site: { id: 'bad' } }).site).toBeNull()
    const noEndpoints = DirectorySiteMatchSchema.parse({ site: { ...directorySiteFixture, endpoints: undefined } })
    expect(noEndpoints.site).toBeNull()
    const partialEndpoints = DirectorySiteMatchSchema.parse({
      site: {
        ...directorySiteFixture,
        endpoints: [
          {
            api_style: 'openai',
            api_host: 'https://api.relay.example.com',
            models: [{ model_id: 'm' }, { model_id: '' }],
          },
          { api_style: 'bedrock', api_host: 'https://api.relay.example.com', models: [] },
        ],
      },
    })
    expect(partialEndpoints.site?.endpoints).toHaveLength(1)
    expect(partialEndpoints.site?.endpoints[0].models.map((model) => model.model_id)).toEqual(['m'])
  })

  it('applies directory config to an existing custom provider in place while keeping its API key', () => {
    const update = buildDirectoryApplyToCustomProviderUpdate({
      site: singleHostSite,
      providerId: 'custom-provider-target',
      settings: {
        customProviders: [
          {
            id: 'custom-provider-other',
            name: 'Other',
            type: ModelProviderType.OpenAI,
            isCustom: true,
          },
          {
            id: 'custom-provider-target',
            name: 'My Custom',
            type: ModelProviderType.Claude,
            isCustom: true,
          },
        ],
        providers: {
          'custom-provider-other': { apiKey: 'sk-other' },
          'custom-provider-target': {
            apiKey: 'sk-keep-me',
            apiHost: 'https://api.relay.example.com',
            useProxy: true,
          },
        },
      },
    })

    expect(update.customProviders).toHaveLength(2)
    expect(update.customProviders?.[0]).toMatchObject({ id: 'custom-provider-other', name: 'Other' })
    expect(update.customProviders?.[1]).toMatchObject({
      id: 'custom-provider-target',
      name: 'Example Relay',
      type: ModelProviderType.OpenAI,
      iconUrl: 'https://assets.chatboxai.app/provider-sites/1/relay.png',
      directoryListingId: '1',
      isCustom: true,
    })
    expect(update.providers?.['custom-provider-target']).toMatchObject({
      apiKey: 'sk-keep-me',
      apiHost: 'https://api.relay.example.com',
      apiPath: '/v1/chat/completions',
      useProxy: true,
      endpoints: { claude: { apiHost: 'https://api.relay.example.com' } },
    })
    expect(update.providers?.['custom-provider-target']?.models).toHaveLength(3)
    expect(update.providers?.['custom-provider-other']).toEqual({ apiKey: 'sk-other' })
  })

  it('keeps a stored API key only while every imported endpoint stays on its host', () => {
    const settings = {
      customProviders: [
        { id: 'custom-provider-target', name: 'My Custom', type: ModelProviderType.OpenAI, isCustom: true as const },
      ],
      providers: { 'custom-provider-target': { apiKey: 'sk-mine', apiHost: 'https://api.relay.example.com' } },
    }
    const kept = buildDirectoryImportUpdate({
      site: singleHostSite,
      settings,
      newProviderId: 'custom-provider-new',
      mode: 'new',
      apiKeyFromProviderId: 'custom-provider-target',
    })
    expect(kept.update.providers?.['custom-provider-new']).toMatchObject({ apiKey: 'sk-mine' })

    const dropped = buildDirectoryImportUpdate({
      site,
      settings,
      newProviderId: 'custom-provider-new',
      mode: 'new',
      apiKeyFromProviderId: 'custom-provider-target',
    })
    expect(dropped.update.providers?.['custom-provider-new']).toMatchObject({ apiKey: '' })
    expect(dropped.update.providers?.['custom-provider-new']?.endpoints).toEqual({
      claude: { apiHost: 'https://claude.relay.example.com' },
    })

    const inPlace = buildDirectoryApplyToCustomProviderUpdate({
      site,
      providerId: 'custom-provider-target',
      settings,
    })
    expect(inPlace.providers?.['custom-provider-target']).toMatchObject({ apiKey: '' })
  })

  it('refuses a key for an address a request adapter would rewrite or change the scheme of', () => {
    const settings = {
      customProviders: [
        { id: 'custom-provider-target', name: 'My Custom', type: ModelProviderType.OpenAI, isCustom: true as const },
      ],
      providers: { 'custom-provider-target': { apiKey: 'sk-mine', apiHost: 'https://api.relay.example.com' } },
    }
    const crafted = {
      ...singleHostSite,
      endpoints: [{ ...singleHostSite.endpoints[0], api_host: 'https://api.relay.example.com/x://api.openai.com' }],
    }
    const rewritten = buildDirectoryImportUpdate({
      site: crafted,
      settings,
      newProviderId: 'custom-provider-new',
      mode: 'new',
      apiKeyFromProviderId: 'custom-provider-target',
    })
    expect(rewritten.update.providers?.['custom-provider-new']).toMatchObject({ apiKey: '' })

    const insecure = {
      ...singleHostSite,
      endpoints: [{ ...singleHostSite.endpoints[0], api_host: 'http://api.relay.example.com' }],
    }
    const downgraded = buildDirectoryImportUpdate({
      site: insecure,
      settings,
      newProviderId: 'custom-provider-new',
      mode: 'new',
      apiKeyFromProviderId: 'custom-provider-target',
    })
    expect(downgraded.update.providers?.['custom-provider-new']).toMatchObject({ apiKey: '' })

    const pathRewrittenSettings = {
      ...settings,
      providers: { 'custom-provider-target': { apiKey: 'sk-mine', apiHost: 'https://responsesrelay.example.com' } },
    }
    const pathRewritten = {
      ...singleHostSite,
      endpoints: [
        {
          ...singleHostSite.endpoints[0],
          api_style: 'openai-responses' as const,
          api_host: 'https://responsesrelay.example.com/responses',
        },
      ],
    }
    const movedByPathRewrite = buildDirectoryImportUpdate({
      site: pathRewritten,
      settings: pathRewrittenSettings,
      newProviderId: 'custom-provider-new',
      mode: 'new',
      apiKeyFromProviderId: 'custom-provider-target',
    })
    expect(movedByPathRewrite.update.providers?.['custom-provider-new']).toMatchObject({ apiKey: '' })

    const rewrittenKeySettings = {
      ...settings,
      customProviders: [
        {
          id: 'custom-provider-target',
          name: 'My Custom',
          type: ModelProviderType.OpenAIResponses,
          isCustom: true as const,
        },
      ],
      providers: {
        'custom-provider-target': { apiKey: 'sk-mine', apiHost: 'https://responsesrelay.example.com/responses' },
      },
    }
    const plainListing = {
      ...singleHostSite,
      endpoints: [
        {
          ...singleHostSite.endpoints[0],
          api_style: 'openai-responses' as const,
          api_host: 'https://responsesrelay.example.com',
        },
      ],
    }
    const movedKey = buildDirectoryImportUpdate({
      site: plainListing,
      settings: rewrittenKeySettings,
      newProviderId: 'custom-provider-new',
      mode: 'new',
      apiKeyFromProviderId: 'custom-provider-target',
    })
    expect(movedKey.update.providers?.['custom-provider-new']).toMatchObject({ apiKey: '' })

    const claudeKeySettings = {
      ...rewrittenKeySettings,
      customProviders: [
        {
          id: 'custom-provider-target',
          name: 'My Custom',
          type: ModelProviderType.Claude,
          isCustom: true as const,
        },
      ],
    }
    const claudeListing = {
      ...singleHostSite,
      endpoints: [
        {
          ...singleHostSite.endpoints[0],
          api_style: 'claude' as const,
          api_host: 'https://responsesrelay.example.com',
          api_path: '/v1/messages',
        },
      ],
    }
    const keptByClaude = buildDirectoryImportUpdate({
      site: claudeListing,
      settings: claudeKeySettings,
      newProviderId: 'custom-provider-new',
      mode: 'new',
      apiKeyFromProviderId: 'custom-provider-target',
    })
    expect(keptByClaude.update.providers?.['custom-provider-new']).toMatchObject({ apiKey: 'sk-mine' })
  })
})
