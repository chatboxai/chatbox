import { buildImportedProviderSettingsUpdate } from '@shared/providers/import-provider-settings'
import { ModelProviderType } from '@shared/types'
import { describe, expect, it } from 'vitest'
import { directoryCollectingSiteFixture, directoryListFixture, directorySiteFixture } from './fixtures'
import {
  directoryMetricsNotice,
  directoryModelMetricRows,
  directoryRequests,
  directoryUsers,
  formatDirectoryModelMetrics,
} from './format'
import { buildDirectoryImportUpdate, buildDirectoryProviderConfig, findDirectoryProvider } from './import'
import { DirectoryListSchema, DirectorySiteDetailSchema } from './schema'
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
    })
    expect(created.isUpdate).toBe(false)
    expect(created.providerId).toBe('custom-provider-new')
    expect(created.update.customProviders?.[0]).toMatchObject({ id: 'custom-provider-new', directoryListingId: '1' })

    const updated = buildDirectoryImportUpdate({
      site,
      settings: {
        providers: { 'custom-provider-1': { apiKey: 'sk-mine' } },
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
    })
    expect(updated.isUpdate).toBe(true)
    expect(updated.providerId).toBe('custom-provider-1')
    expect(updated.update.customProviders).toHaveLength(1)
    expect(updated.update.providers?.['custom-provider-1']).toMatchObject({
      apiKey: 'sk-mine',
      apiHost: 'https://api.relay.example.com',
    })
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
