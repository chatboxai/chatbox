import { Flex, Select, Text, UnstyledButton } from '@mantine/core'
import { CHATBOX_AI_ENABLED } from '@shared/open-build'
import type { Settings } from '@shared/types'
import { IconCheck, IconX } from '@tabler/icons-react'
import { createFileRoute } from '@tanstack/react-router'
import { ofetch } from 'ofetch'
import { useTranslation } from 'react-i18next'
import { trackJkClickEvent } from '@/analytics/jk'
import { JK_EVENTS, JK_PAGE_NAMES } from '@/analytics/jk-events'
import { AdaptiveSelect } from '@/components/AdaptiveSelect'
import { CheckedFieldRow } from '@/components/settings/CheckedFieldRow'
import { DeepSeekProviderKeyRow } from '@/components/settings/DeepSeekProviderKeyRow'
import { GlmProviderKeyRow } from '@/components/settings/GlmProviderKeyRow'
import { KimiProviderKeyRow } from '@/components/settings/KimiProviderKeyRow'
import { SettingRow, SettingSwitchRow, SettingsPage, SettingsSection } from '@/components/settings/SettingsLayout'
import { AppTooltip as Tooltip } from '@/components/ui/tooltip'
import { PROVIDERS_WITH_PARSE_LINK } from '@/packages/web-search'
import { BochaSearch } from '@/packages/web-search/bocha'
import { WEB_SEARCH_PROVIDERS, type WebSearchProviderValue } from '@/packages/web-search/constants'
import { QUERIT_SEARCH_URL } from '@/packages/web-search/querit'
import { SearxngSearch } from '@/packages/web-search/searxng'
import platform from '@/platform'
import { useSettingsStore } from '@/stores/settingsStore'

export const Route = createFileRoute('/settings/web-search')({
  component: RouteComponent,
})

type WebSearchSettings = Settings['extension']['webSearch']

const QUERIT_MAX_RESULTS = Array.from({ length: 10 }, (_, index) => String(index + 1))

async function checkTavily(apiKey: string) {
  await ofetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: { query: 'Chatbox', search_depth: 'basic', include_domains: [], exclude_domains: [] },
  })
}

async function checkQuerit(apiKey: string) {
  await ofetch(QUERIT_SEARCH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: { query: 'Chatbox' },
  })
}

function ProvidedTools({ provider }: { provider: WebSearchProviderValue }) {
  const { t } = useTranslation()
  const tools = [
    { label: t('Web Search'), supported: true },
    { label: t('Read Webpage'), supported: PROVIDERS_WITH_PARSE_LINK.has(provider) },
  ]
  return (
    <Flex gap="sm" wrap="wrap" align="center" mt={2}>
      <Text fz={12} lh="18px" c="chatbox-tertiary">
        {t('Provided tools')}
      </Text>
      {tools.map(({ label, supported }) => (
        <Flex key={label} align="center" gap={4}>
          {supported ? (
            <IconCheck size={14} className="text-chatbox-tint-success" />
          ) : (
            <IconX size={14} className="text-chatbox-tint-tertiary" />
          )}
          <Text fz={12} lh="18px" c={supported ? 'chatbox-secondary' : 'chatbox-tertiary'}>
            {label}
          </Text>
        </Flex>
      ))}
    </Flex>
  )
}

export function RouteComponent() {
  const { t } = useTranslation()
  const setSettings = useSettingsStore((state) => state.setSettings)
  const extension = useSettingsStore((state) => state.extension)
  const licenseKey = useSettingsStore((state) => state.licenseKey)
  const webSearch = extension.webSearch
  const provider = webSearch.provider

  const updateWebSearch = (patch: Partial<WebSearchSettings>) =>
    setSettings({ extension: { ...extension, webSearch: { ...webSearch, ...patch } } })

  const providerNote =
    provider === 'build-in'
      ? t('Chatbox Search is a paid feature with advanced capabilities and better performance.')
      : provider === 'bing'
        ? t('Bing Search is provided for free use, but it may have limitations and is subject to change by Microsoft.')
        : undefined

  return (
    <SettingsPage title={t('Web Search')} description={t('The search service used when a model searches the web.')}>
      <SettingsSection title={t('Server-side Search')}>
        <SettingSwitchRow
          id="native-responses-search"
          label={t('Native web_search (OpenAI Responses)')}
          description={t(
            'Use the model server\'s built-in web search instead of a client-side search engine. Applies to OpenAI Responses models only (e.g. Kimi Coding Plan via a relay); other models still use the search provider below. Turn on Web Search in the conversation to use it.'
          )}
          checked={webSearch.nativeResponsesSearch ?? false}
          onChange={(checked) => updateWebSearch({ nativeResponsesSearch: checked })}
        />
      </SettingsSection>

      <SettingsSection title={t('Search Provider')}>
        <SettingRow
          id="search-provider"
          label={t('Search Provider')}
          description={providerNote}
          status={<ProvidedTools provider={provider} />}
          controlLayout="block"
          control={(fieldId) => (
            <AdaptiveSelect
              id={fieldId}
              comboboxProps={{ withinPortal: true, withArrow: true }}
              aria-label={t('Search Provider') ?? undefined}
              data={WEB_SEARCH_PROVIDERS.map((p) => ({ value: p.value, label: p.label }))}
              value={provider}
              onChange={(value) => {
                if (!value) return
                const nextProvider = value as WebSearchProviderValue
                // 备用提供方不能与主提供方相同，切换主提供方时自动让开
                if ((webSearch.fallbackProvider ?? 'none') === nextProvider) {
                  updateWebSearch({ provider: nextProvider, fallbackProvider: 'none' })
                  return
                }
                updateWebSearch({ provider: nextProvider })
              }}
            />
          )}
        />
        {provider === 'deepseek' && <DeepSeekProviderKeyRow />}
        {provider === 'kimi' && <KimiProviderKeyRow />}
        {provider === 'glm' && <GlmProviderKeyRow />}
        {provider === 'searxng' && (
          <CheckedFieldRow
            key="searxng"
            id="searxng-url"
            label={t('SearXNG Instance URL')}
            description={t('The SearXNG instance must enable JSON output format in search settings.')}
            value={webSearch.searxngBaseUrl}
            onChange={(searxngBaseUrl) => updateWebSearch({ searxngBaseUrl })}
            placeholder="https://searx.example.com"
            check={async (url) => {
              await new SearxngSearch(url).search('Chatbox')
            }}
            failureMessage={t('Connection failed!')}
          />
        )}
        {provider === 'tavily' && (
          <CheckedFieldRow
            key="tavily"
            id="tavily-api-key"
            label={t('Tavily API Key')}
            secret
            value={webSearch.tavilyApiKey}
            onChange={(tavilyApiKey) => updateWebSearch({ tavilyApiKey })}
            check={checkTavily}
            failureMessage={t('API key invalid!')}
            getKeyUrl="https://app.tavily.com?utm_source=chatbox"
          />
        )}
        {provider === 'bocha' && (
          <CheckedFieldRow
            key="bocha"
            id="bocha-api-key"
            label={t('BoCha API Key')}
            secret
            value={webSearch.bochaApiKey}
            onChange={(bochaApiKey) => updateWebSearch({ bochaApiKey })}
            check={async (apiKey) => {
              await new BochaSearch(apiKey).search('Chatbox')
            }}
            failureMessage={t('API key invalid!')}
            getKeyUrl="https://open.bochaai.com"
          />
        )}
        {provider === 'querit' && (
          <CheckedFieldRow
            key="querit"
            id="querit-api-key"
            label={t('Querit API Key')}
            secret
            value={webSearch.queritApiKey}
            onChange={(queritApiKey) => updateWebSearch({ queritApiKey })}
            placeholder={t('Enter your Querit API Key') ?? undefined}
            check={checkQuerit}
            failureMessage={t('API key invalid!')}
            getKeyUrl="https://www.querit.ai"
          />
        )}
      </SettingsSection>

      <SettingsSection title={t('Fallback')}>
        <SettingRow
          id="fallback-provider"
          label={t('Fallback Search Provider')}
          description={t(
            'If the selected search provider fails (missing key, network error, rate limit), Chatbox retries the search with this provider.'
          )}
          control={(fieldId) => (
            <AdaptiveSelect
              id={fieldId}
              comboboxProps={{ withinPortal: true, withArrow: true }}
              aria-label={t('Fallback Search Provider') ?? undefined}
              data={[
                { value: 'none', label: 'None' },
                ...WEB_SEARCH_PROVIDERS.map((p) => ({
                  value: p.value,
                  label: p.label,
                  // The primary provider cannot also be the fallback; keep it visible but not selectable.
                  disabled: p.value === provider,
                })),
              ]}
              value={webSearch.fallbackProvider ?? 'none'}
              onChange={(value) =>
                updateWebSearch({ fallbackProvider: value as WebSearchSettings['fallbackProvider'] })
              }
            />
          )}
        />
      </SettingsSection>

      {provider === 'querit' && (
        <SettingsSection title={t('Querit Search Options')}>
          <SettingRow
            id="querit-max-results"
            label={t('Max Results')}
            description={t('Maximum number of results to return.')}
            control={(fieldId) => (
              <Select
                id={fieldId}
                w={120}
                comboboxProps={{ withinPortal: true, withArrow: true }}
                aria-label={t('Max Results') ?? undefined}
                data={QUERIT_MAX_RESULTS}
                value={String(webSearch.queritMaxResults || 5)}
                onChange={(value) => value && updateWebSearch({ queritMaxResults: Number.parseInt(value, 10) })}
              />
            )}
          />
          <SettingRow
            id="querit-time-range"
            label={t('Time Range')}
            description={t('Time range of the search. For example, the last month.')}
            control={(fieldId) => (
              <Select
                id={fieldId}
                w={120}
                comboboxProps={{ withinPortal: true, withArrow: true }}
                aria-label={t('Time Range') ?? undefined}
                data={[
                  { value: 'none', label: 'None' },
                  { value: 'd1', label: 'Day' },
                  { value: 'w1', label: 'Week' },
                  { value: 'm1', label: 'Month' },
                  { value: 'y1', label: 'Year' },
                ]}
                value={webSearch.queritTimeRange || 'none'}
                onChange={(value) => value && updateWebSearch({ queritTimeRange: value })}
              />
            )}
          />
        </SettingsSection>
      )}

      {CHATBOX_AI_ENABLED && provider !== 'build-in' && !licenseKey && (
        <Tooltip
          label={t(
            'Note: If you have never had a license before, you can claim it after logging in on the official website. Quota refreshed daily.'
          )}
          withArrow
          multiline
          maw={280}
          position="bottom-start"
        >
          <UnstyledButton
            className="self-start px-1 text-xs text-chatbox-tint-tertiary"
            onClick={() => {
              trackJkClickEvent(JK_EVENTS.FREE_LICENSE_CLAIM_CLICK, {
                pageName: JK_PAGE_NAMES.SETTING_PAGE,
                content: 'settings_websearch',
              })
              platform.openLink('https://chatboxai.app/login')
            }}
          >
            {t('You can ')}
            <span className="text-chatbox-tint-brand underline decoration-dotted">{t('try Chatbox AI')}</span>
            {t(' for free now!')}
          </UnstyledButton>
        </Tooltip>
      )}
    </SettingsPage>
  )
}
