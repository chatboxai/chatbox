import { SegmentedControl, Select, Text, UnstyledButton } from '@mantine/core'
import { useElementSize } from '@mantine/hooks'
import { getProviderDisplayName } from '@shared/providers'
import type { TokenUsageCounts, TokenUsageLedger } from '@shared/token-usage/ledger'
import {
  ALL_TOKEN_USAGE_DEVICES,
  cacheHitRate,
  listTokenUsageDevices,
  listTokenUsageModels,
  OTHER_PROVIDERS_KEY,
  reportedRequests,
  summarizeTokenUsage,
  summarizeTokenUsageActivity,
  TOKEN_USAGE_ACTIVITY_LEVELS,
  TOKEN_USAGE_DAY_BUCKETS,
  TOKEN_USAGE_WEEK_BUCKETS,
  type TokenUsageActivity,
  type TokenUsageDeviceOption,
  type TokenUsageFilter,
  type TokenUsageGranularity,
  type TokenUsageModelOption,
  type TokenUsageProviderSummary,
  type TokenUsageSummary,
  totalTokens,
} from '@shared/token-usage/summary'
import { IconChevronRight } from '@tabler/icons-react'
import clsx from 'clsx'
import type { TFunction } from 'i18next'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ScalableIcon } from '@/components/common/ScalableIcon'
import { SettingsSection, useSettingsDensity } from '@/components/settings/SettingsLayout'
import { getCurrentTokenUsageDeviceId, tokenUsageStore } from '@/packages/token-usage'
import { useSettingsStore } from '@/stores/settingsStore'

const CHART_COLORS = [1, 2, 3, 4, 5].map((index) => `var(--chatbox-chart-${index})`)
const OTHER_COLOR = 'var(--chatbox-tint-gray)'

function callTypeLabel(t: TFunction, callType: string): string {
  switch (callType) {
    case 'chat':
      return t('Chat')
    case 'agent':
      return t('Agent')
    case 'naming':
      return t('Auto naming')
    case 'compaction':
      return t('Context compaction')
    case 'agent_mode_suggestion':
      return t('Agent mode suggestion')
    case 'voice_correction':
      return t('Voice input correction')
    case 'ocr':
      return t('OCR')
    case 'kb_ocr':
      return t('Knowledge base OCR')
    case 'command_check':
      return t('Command safety check')
    case 'tool_planning':
      return t('Tool planning')
    case 'model_test':
      return t('Model test')
    default:
      return callType
  }
}

interface TokenUsageData {
  ledger: TokenUsageLedger
  currentDeviceId: string
}

function useTokenUsageData(): TokenUsageData | null {
  const [data, setData] = useState<TokenUsageData | null>(null)
  useEffect(() => {
    let active = true
    const load = async () => {
      const [ledger, currentDeviceId] = await Promise.all([tokenUsageStore.read(), getCurrentTokenUsageDeviceId()])
      if (active) setData({ ledger, currentDeviceId })
    }
    void load().catch((error) => console.warn('Failed to load token usage', error))
    const unsubscribe = tokenUsageStore.subscribe(() => void load().catch(() => undefined))
    return () => {
      active = false
      unsubscribe()
    }
  }, [])
  return data
}

function useFormatters() {
  const { i18n } = useTranslation()
  return useMemo(() => {
    const compact = new Intl.NumberFormat(i18n.language, { notation: 'compact', maximumFractionDigits: 1 })
    const integer = new Intl.NumberFormat(i18n.language)
    const percent = new Intl.NumberFormat(i18n.language, { style: 'percent', maximumFractionDigits: 1 })
    const date = new Intl.DateTimeFormat(i18n.language, { month: 'numeric', day: 'numeric' })
    const hour = new Intl.DateTimeFormat(i18n.language, { hour: '2-digit', minute: '2-digit' })
    return {
      hour: (value: Date) => hour.format(value),
      tokens: (value: number) => compact.format(value),
      integer: (value: number) => integer.format(value),
      percent: (value: number) => percent.format(value),
      date: (value: Date) => date.format(value),
    }
  }, [i18n.language])
}

function useProviderName() {
  const customProviders = useSettingsStore((state) => state.customProviders)
  return (ledger: TokenUsageLedger, providerId: string) =>
    getProviderDisplayName(providerId, customProviders) || ledger.providerNames[providerId] || providerId
}

export function TokenUsageDashboard() {
  const { t } = useTranslation()
  const data = useTokenUsageData()
  const [granularity, setGranularity] = useState<TokenUsageGranularity>('day')
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null)
  const [filter, setFilter] = useState<TokenUsageFilter>({})

  const devices = useMemo(() => (data ? listTokenUsageDevices(data.ledger, data.currentDeviceId) : []), [data])
  const multipleDevices = devices.length > 1
  const deviceId = (multipleDevices ? selectedDeviceId : null) ?? data?.currentDeviceId ?? ''
  const models = useMemo(() => (data ? listTokenUsageModels(data.ledger, deviceId) : []), [data, deviceId])
  const summary = useMemo(
    () =>
      data ? summarizeTokenUsage(data.ledger, { deviceId, devices, granularity, now: new Date(), filter }) : undefined,
    [data, deviceId, devices, granularity, filter]
  )
  const activity = useMemo(
    () => (data ? summarizeTokenUsageActivity(data.ledger, { deviceId, now: new Date(), filter }) : undefined),
    [data, deviceId, filter]
  )

  if (!data || !summary || !activity) return null

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        {multipleDevices && (
          <DeviceSelect
            devices={devices}
            value={deviceId}
            onChange={(id) => {
              setSelectedDeviceId(id)
              setFilter({})
            }}
          />
        )}
        <UsageFilterSelects ledger={data.ledger} models={models} filter={filter} onChange={setFilter} />
        <div className="flex items-center gap-3 ml-auto">
          {(granularity === 'day' || granularity === 'week') && (
            <Text fz={13} c="chatbox-tertiary">
              {granularity === 'day'
                ? t('Last {{count}} days', { count: TOKEN_USAGE_DAY_BUCKETS })
                : t('Last {{count}} weeks', { count: TOKEN_USAGE_WEEK_BUCKETS })}
            </Text>
          )}
          <SegmentedControl
            size="xs"
            value={granularity}
            onChange={(value) => setGranularity(value as TokenUsageGranularity)}
            data={[
              { value: 'today', label: t('Today') },
              { value: 'hours', label: t('Last 24 hours') },
              { value: 'day', label: t('Daily') },
              { value: 'week', label: t('Weekly') },
            ]}
          />
        </div>
      </div>
      <SummaryCards counts={summary.counts} />
      {summary.counts.requests === 0 ? (
        <EmptyState />
      ) : (
        <UsageChart summary={summary} ledger={data.ledger} granularity={granularity} />
      )}
      {activity.activeDays > 0 && <ActivityHeatmap activity={activity} />}
      {summary.counts.requests > 0 && (
        <>
          <Breakdown summary={summary} ledger={data.ledger} />
          <CallTypes summary={summary} />
          {multipleDevices && deviceId === ALL_TOKEN_USAGE_DEVICES && <DeviceUsage summary={summary} />}
        </>
      )}
    </div>
  )
}

function DeviceSelect({
  devices,
  value,
  onChange,
}: {
  devices: TokenUsageDeviceOption[]
  value: string
  onChange: (value: string) => void
}) {
  const { t } = useTranslation()
  return (
    <Select
      aria-label={t('Device') ?? undefined}
      size="xs"
      w={240}
      allowDeselect={false}
      value={value}
      onChange={(next) => {
        if (next) onChange(next)
      }}
      data={[
        ...devices.map((device) => ({
          value: device.id,
          label: device.isCurrent ? `${t('This device')} · ${device.label}` : device.label || device.id.slice(0, 8),
        })),
        { value: ALL_TOKEN_USAGE_DEVICES, label: t('All devices') },
      ]}
    />
  )
}

const ALL_FILTER_VALUE = '__all__'

function UsageFilterSelects({
  ledger,
  models,
  filter,
  onChange,
}: {
  ledger: TokenUsageLedger
  models: TokenUsageModelOption[]
  filter: TokenUsageFilter
  onChange: (filter: TokenUsageFilter) => void
}) {
  const { t } = useTranslation()
  const providerName = useProviderName()
  if (models.length === 0) return null
  const providerModels = models.find((option) => option.providerId === filter.providerId)?.modelIds ?? []
  return (
    <>
      <Select
        aria-label={t('Provider') ?? undefined}
        size="xs"
        w={180}
        allowDeselect={false}
        value={filter.providerId ?? ALL_FILTER_VALUE}
        onChange={(next) => onChange(next && next !== ALL_FILTER_VALUE ? { providerId: next } : {})}
        data={[
          { value: ALL_FILTER_VALUE, label: t('All providers') },
          ...models.map((option) => ({ value: option.providerId, label: providerName(ledger, option.providerId) })),
        ]}
      />
      {filter.providerId !== undefined && (
        <Select
          aria-label={t('Model') ?? undefined}
          size="xs"
          w={220}
          allowDeselect={false}
          searchable
          value={filter.modelId ?? ALL_FILTER_VALUE}
          onChange={(next) =>
            onChange({
              providerId: filter.providerId,
              modelId: next && next !== ALL_FILTER_VALUE ? next : undefined,
            })
          }
          data={[
            { value: ALL_FILTER_VALUE, label: t('All models') },
            ...providerModels.map((modelId) => ({ value: modelId, label: modelId || '—' })),
          ]}
        />
      )}
    </>
  )
}

function StatCard({ label, value, detail }: { label: string; value: string; detail?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 rounded-xl border border-solid border-chatbox-border-primary bg-chatbox-background-raised px-4 py-3 min-w-0">
      <Text fz={12} c="chatbox-tertiary">
        {label}
      </Text>
      <Text fz={22} fw={600} lh="28px" className="tabular-nums">
        {value}
      </Text>
      <Text fz={12} c="chatbox-tertiary" className="min-h-[18px]">
        {detail}
      </Text>
    </div>
  )
}

function cacheDetail(t: TFunction, format: ReturnType<typeof useFormatters>, counts: TokenUsageCounts): string {
  const rate = cacheHitRate(counts)
  const parts = [
    rate === undefined
      ? t('Cached {{value}}', { value: format.tokens(counts.cachedInputTokens) })
      : t('Cached {{value}} ({{rate}})', {
          value: format.tokens(counts.cachedInputTokens),
          rate: format.percent(rate),
        }),
  ]
  if (counts.cacheWriteTokens > 0)
    parts.push(t('Cache writes {{value}}', { value: format.tokens(counts.cacheWriteTokens) }))
  return parts.join(' · ')
}

function SummaryCards({ counts }: { counts: TokenUsageCounts }) {
  const { t } = useTranslation()
  const format = useFormatters()
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
      <StatCard label={t('Total tokens')} value={format.tokens(totalTokens(counts))} />
      <StatCard label={t('Input')} value={format.tokens(counts.inputTokens)} detail={cacheDetail(t, format, counts)} />
      <StatCard
        label={t('Output')}
        value={format.tokens(counts.outputTokens)}
        detail={t('Reasoning {{value}}', { value: format.tokens(counts.reasoningTokens) })}
      />
      <StatCard
        label={t('Requests')}
        value={format.integer(counts.requests)}
        detail={
          counts.unreportedRequests > 0
            ? t('{{reported}} / {{total}} requests have token data', {
                reported: format.integer(reportedRequests(counts)),
                total: format.integer(counts.requests),
              })
            : undefined
        }
      />
    </div>
  )
}

function EmptyState() {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col items-center gap-1 rounded-xl border border-dashed border-chatbox-border-primary px-4 py-10 text-center">
      <Text fz={14} fw={600}>
        {t('No usage in this period')}
      </Text>
      <Text fz={13} c="chatbox-tertiary">
        {t('Usage is recorded each time a model responds.')}
      </Text>
    </div>
  )
}

function chartColor(keys: string[], key: string): string {
  if (key === OTHER_PROVIDERS_KEY) return OTHER_COLOR
  return CHART_COLORS[keys.indexOf(key) % CHART_COLORS.length]
}

function UsageChart({
  summary,
  ledger,
  granularity,
}: {
  summary: TokenUsageSummary
  ledger: TokenUsageLedger
  granularity: TokenUsageGranularity
}) {
  const { t } = useTranslation()
  const format = useFormatters()
  const providerName = useProviderName()
  const max = Math.max(...summary.buckets.map((bucket) => bucket.totalTokens), 1)
  const label = (key: string) =>
    key === OTHER_PROVIDERS_KEY ? t('Other') : summary.chartSegment === 'model' ? key || '—' : providerName(ledger, key)
  const density = useSettingsDensity()
  const hourly = granularity === 'today' || granularity === 'hours'
  const bucketLabel = (date: Date) => (hourly ? format.hour(date) : format.date(date))
  const labelEvery =
    density === 'touch' ? Math.ceil(summary.buckets.length / 4) : hourly ? 4 : summary.buckets.length > 7 ? 2 : 1
  const title = hourly ? t('Hourly tokens') : granularity === 'day' ? t('Daily tokens') : t('Weekly tokens')
  return (
    <SettingsSection title={title}>
      <div className="flex gap-2 px-4 pt-4">
        <div className="flex flex-col justify-between h-44 w-10 text-right text-[11px] text-chatbox-tint-tertiary tabular-nums">
          <span>{format.tokens(max)}</span>
          <span>{format.tokens(max / 2)}</span>
          <span>0</span>
        </div>
        <div className="flex-1 min-w-0 flex flex-col gap-1.5">
          <div className="h-44 flex items-end gap-1 border-0 border-b border-solid border-chatbox-border-primary">
            {summary.buckets.map((bucket) => (
              <div
                key={bucket.start.getTime()}
                title={`${bucketLabel(bucket.start)} · ${format.tokens(bucket.totalTokens)}`}
                className="flex-1 min-w-0 flex flex-col-reverse rounded-t overflow-hidden"
                style={{ height: `${(bucket.totalTokens / max) * 100}%` }}
              >
                {bucket.segments.map((segment) => (
                  <div
                    key={segment.key}
                    style={{
                      height: `${(segment.totalTokens / bucket.totalTokens) * 100}%`,
                      background: chartColor(summary.chartKeys, segment.key),
                    }}
                  />
                ))}
              </div>
            ))}
          </div>
          <div className="flex gap-1">
            {summary.buckets.map((bucket, index) => (
              <span
                key={bucket.start.getTime()}
                className="flex-1 min-w-0 flex justify-center text-[11px] text-chatbox-tint-tertiary whitespace-nowrap"
              >
                {(summary.buckets.length - 1 - index) % labelEvery === 0 ? bucketLabel(bucket.start) : ''}
              </span>
            ))}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 px-4 pt-2 pb-3 pl-16">
        {summary.chartKeys.map((key) => (
          <span key={key} className="flex items-center gap-1.5 text-xs text-chatbox-tint-secondary">
            <span
              className="inline-block w-2.5 h-2.5 rounded-sm"
              style={{ background: chartColor(summary.chartKeys, key) }}
            />
            {label(key)}
          </span>
        ))}
      </div>
    </SettingsSection>
  )
}

type BreakdownView = 'provider' | 'model'

const ACTIVITY_MIN_CELL = 9
const ACTIVITY_CELL_GAP = 3
const ACTIVITY_LEGEND_LEVELS = Array.from({ length: TOKEN_USAGE_ACTIVITY_LEVELS + 1 }, (_, level) => level)

function activityCellStyle(level: number) {
  return level === 0 ? undefined : { opacity: 0.25 + (0.75 * level) / TOKEN_USAGE_ACTIVITY_LEVELS }
}

function ActivityCell({ level, title }: { level: number; title?: string }) {
  return (
    <div
      title={title}
      className={clsx(
        'aspect-square rounded-[2px]',
        level === 0 ? 'bg-chatbox-background-gray-secondary' : 'bg-chatbox-tint-brand'
      )}
      style={activityCellStyle(level)}
    />
  )
}

function ActivityHeatmap({ activity }: { activity: TokenUsageActivity }) {
  const { t, i18n } = useTranslation()
  const format = useFormatters()
  const labels = useMemo(() => {
    const month = new Intl.DateTimeFormat(i18n.language, { month: 'short' })
    const weekday = new Intl.DateTimeFormat(i18n.language, { weekday: 'short' })
    return { month: (date: Date) => month.format(date), weekday: (date: Date) => weekday.format(date) }
  }, [i18n.language])

  const { ref, width } = useElementSize()
  const fittingWeeks = Math.floor((width + ACTIVITY_CELL_GAP) / (ACTIVITY_MIN_CELL + ACTIVITY_CELL_GAP))
  const weeks = width > 0 ? activity.weeks.slice(-Math.max(fittingWeeks, 1)) : activity.weeks
  const monthLabels = weeks.map((week, index) => {
    const previous = weeks[index - 1]
    return index > 0 && previous && previous.start.getMonth() !== week.start.getMonth() && index < weeks.length - 2
      ? labels.month(week.start)
      : ''
  })
  const firstWeek = weeks[0]
  const columns = { gridTemplateColumns: `repeat(${weeks.length}, minmax(0, 1fr))`, gap: ACTIVITY_CELL_GAP }

  return (
    <SettingsSection
      title={t('Activity')}
      action={
        <Text fz={12} c="chatbox-tertiary">
          {t('{{tokens}} tokens on {{count}} days in the past year', {
            tokens: format.tokens(activity.totalTokens),
            count: activity.activeDays,
          })}
        </Text>
      }
    >
      <div className="flex gap-2 px-4 pt-4 pb-3">
        <div className="grid grid-rows-[auto_repeat(7,minmax(0,1fr))] gap-[3px] text-[10px] leading-none text-chatbox-tint-tertiary">
          <span>&nbsp;</span>
          {firstWeek?.days.map((_, dayIndex) => {
            const date = new Date(
              firstWeek.start.getFullYear(),
              firstWeek.start.getMonth(),
              firstWeek.start.getDate() + dayIndex
            )
            return (
              <span key={date.getTime()} className="flex items-center">
                {dayIndex % 2 === 0 ? labels.weekday(date) : ''}
              </span>
            )
          })}
        </div>
        <div ref={ref} className="flex-1 min-w-0 flex flex-col gap-[3px]">
          <div className="grid text-[10px] leading-none text-chatbox-tint-tertiary" style={columns}>
            {weeks.map((week, index) => (
              <span key={week.start.getTime()} className="whitespace-nowrap overflow-visible">
                {monthLabels[index]}
              </span>
            ))}
          </div>
          <div className="grid grid-flow-col grid-rows-7" style={columns}>
            {weeks.flatMap((week) =>
              week.days.map((day, dayIndex) =>
                day ? (
                  <ActivityCell
                    key={day.date.getTime()}
                    level={day.level}
                    title={`${format.date(day.date)} · ${t('{{tokens}} tokens, {{count}} requests', {
                      tokens: format.tokens(day.totalTokens),
                      count: day.requests,
                    })}`}
                  />
                ) : (
                  <div key={`${week.start.getTime()}-${dayIndex}`} className="aspect-square" />
                )
              )
            )}
          </div>
        </div>
      </div>
      <div className="flex items-center justify-end gap-[3px] px-4 pb-3 text-[11px] text-chatbox-tint-tertiary">
        <span className="mr-1">{t('heatmap-less')}</span>
        {ACTIVITY_LEGEND_LEVELS.map((level) => (
          <div key={level} className="w-2.5">
            <ActivityCell level={level} />
          </div>
        ))}
        <span className="ml-1">{t('heatmap-more')}</span>
      </div>
    </SettingsSection>
  )
}

function Breakdown({ summary, ledger }: { summary: TokenUsageSummary; ledger: TokenUsageLedger }) {
  const { t } = useTranslation()
  const density = useSettingsDensity()
  const [view, setView] = useState<BreakdownView>('provider')
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const providerName = useProviderName()
  const total = totalTokens(summary.counts)
  const models = useMemo(
    () =>
      summary.providers
        .flatMap((provider) => provider.models)
        .sort((left, right) => totalTokens(right.counts) - totalTokens(left.counts)),
    [summary.providers]
  )
  const toggle = (provider: TokenUsageProviderSummary) =>
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(provider.providerId)) next.delete(provider.providerId)
      else next.add(provider.providerId)
      return next
    })

  return (
    <SettingsSection
      title={t('Details')}
      action={
        <SegmentedControl
          size="xs"
          value={view}
          onChange={(value) => setView(value as BreakdownView)}
          data={[
            { value: 'provider', label: t('By provider') },
            { value: 'model', label: t('By model') },
          ]}
        />
      }
      footer={
        summary.counts.unreportedRequests > 0 ? (
          <Text fz={12} c="chatbox-tertiary" px={4}>
            {t('Requests that failed, were cancelled or returned no usage are counted without tokens.')}
          </Text>
        ) : undefined
      }
    >
      <div className="overflow-x-auto">
        <table
          className={clsx('w-full border-collapse text-[13px] tabular-nums', density !== 'touch' && 'min-w-[600px]')}
        >
          <thead>
            <tr className="text-xs text-chatbox-tint-tertiary">
              <th scope="col" className="text-left font-medium px-4 py-2">
                {view === 'provider' ? t('Provider / Model') : t('Model')}
              </th>
              <th scope="col" className="text-right font-medium px-2 py-2">
                {t('Requests')}
              </th>
              {density !== 'touch' && (
                <>
                  <th scope="col" className="text-right font-medium px-2 py-2">
                    {t('Input')}
                  </th>
                  <th scope="col" className="text-right font-medium px-2 py-2">
                    {t('Cache hits')}
                  </th>
                  <th scope="col" className="text-right font-medium px-2 py-2">
                    {t('Output')}
                  </th>
                </>
              )}
              <th scope="col" className="text-right font-medium px-2 py-2">
                {t('Total')}
              </th>
              <th scope="col" className="text-right font-medium pl-2 pr-4 py-2">
                {t('Share')}
              </th>
            </tr>
          </thead>
          <tbody>
            {view === 'provider'
              ? summary.providers.flatMap((provider) => {
                  const open = expanded.has(provider.providerId)
                  return [
                    <UsageRow
                      key={provider.providerId}
                      total={total}
                      counts={provider.counts}
                      label={
                        <UnstyledButton
                          onClick={() => toggle(provider)}
                          aria-expanded={open}
                          className="flex items-center gap-1.5 font-semibold text-[13px]"
                        >
                          <ScalableIcon
                            icon={IconChevronRight}
                            size={14}
                            className={clsx('text-chatbox-tint-tertiary transition-transform', open && 'rotate-90')}
                          />
                          {providerName(ledger, provider.providerId)}
                        </UnstyledButton>
                      }
                    />,
                    ...(open
                      ? provider.models.map((model) => (
                          <UsageRow
                            key={`${provider.providerId}:${model.modelId}`}
                            total={total}
                            counts={model.counts}
                            muted
                            label={<span className="pl-5 break-all">{model.modelId || '—'}</span>}
                          />
                        ))
                      : []),
                  ]
                })
              : models.map((model) => (
                  <UsageRow
                    key={`${model.providerId}:${model.modelId}`}
                    total={total}
                    counts={model.counts}
                    label={
                      <span className="flex flex-col">
                        <span className="break-all">{model.modelId || '—'}</span>
                        <span className="text-xs text-chatbox-tint-tertiary">
                          {providerName(ledger, model.providerId)}
                        </span>
                      </span>
                    }
                  />
                ))}
          </tbody>
        </table>
      </div>
    </SettingsSection>
  )
}

function UsageRow({
  label,
  counts,
  total,
  muted,
}: {
  label: ReactNode
  counts: TokenUsageCounts
  total: number
  muted?: boolean
}) {
  const format = useFormatters()
  const density = useSettingsDensity()
  const share = total > 0 ? totalTokens(counts) / total : 0
  return (
    <tr
      className={clsx(
        'border-0 border-t border-solid border-chatbox-border-primary',
        muted && 'text-chatbox-tint-secondary'
      )}
    >
      <td className="px-4 py-2 align-top">{label}</td>
      <td className="text-right px-2 py-2">{format.integer(counts.requests)}</td>
      {density !== 'touch' && (
        <>
          <td className="text-right px-2 py-2">{format.tokens(counts.inputTokens)}</td>
          <td className="text-right px-2 py-2 text-chatbox-tint-tertiary">{format.tokens(counts.cachedInputTokens)}</td>
          <td className="text-right px-2 py-2">{format.tokens(counts.outputTokens)}</td>
        </>
      )}
      <td className="text-right px-2 py-2 font-semibold">{format.tokens(totalTokens(counts))}</td>
      <td className="text-right pl-2 pr-4 py-2">{format.percent(share)}</td>
    </tr>
  )
}

function ShareBar({
  label,
  value,
  share,
  detail,
}: {
  label: ReactNode
  value: string
  share: number
  detail?: ReactNode
}) {
  return (
    <div className="flex flex-col gap-1.5 px-4 py-3 border-0 border-t border-solid border-chatbox-border-primary first:border-t-0">
      <div className="flex items-center justify-between gap-3 text-[13px]">
        <span className="min-w-0 truncate">{label}</span>
        <span className="tabular-nums">{value}</span>
      </div>
      {detail && (
        <Text fz={12} c="chatbox-tertiary">
          {detail}
        </Text>
      )}
      <div className="h-1.5 rounded-full bg-chatbox-background-gray-secondary overflow-hidden">
        <div className="h-full rounded-full bg-chatbox-tint-brand" style={{ width: `${Math.min(share, 1) * 100}%` }} />
      </div>
    </div>
  )
}

function CallTypes({ summary }: { summary: TokenUsageSummary }) {
  const { t } = useTranslation()
  const format = useFormatters()
  const total = totalTokens(summary.counts)
  return (
    <SettingsSection title={t('By call type')}>
      {summary.callTypes.map(({ callType, counts }) => (
        <ShareBar
          key={callType}
          label={callTypeLabel(t, callType)}
          value={format.tokens(totalTokens(counts))}
          detail={t('Requests: {{count}}', { count: counts.requests })}
          share={total > 0 ? totalTokens(counts) / total : 0}
        />
      ))}
    </SettingsSection>
  )
}

function DeviceUsage({ summary }: { summary: TokenUsageSummary }) {
  const { t } = useTranslation()
  const format = useFormatters()
  const total = totalTokens(summary.counts)
  return (
    <SettingsSection title={t('Usage by device')}>
      {summary.devices.map(({ device, counts }) => (
        <ShareBar
          key={device.id}
          label={device.isCurrent ? `${device.label} · ${t('This device')}` : device.label || device.id.slice(0, 8)}
          value={format.tokens(totalTokens(counts))}
          share={total > 0 ? totalTokens(counts) / total : 0}
        />
      ))}
    </SettingsSection>
  )
}
