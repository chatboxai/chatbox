import type {
  DirectoryApiStyle,
  DirectoryMetrics,
  DirectoryModelMetrics,
  DirectorySite,
  DirectorySiteDetail,
} from './schema'

export const DIRECTORY_MIN_USERS = 20

export type DirectoryCount = { kind: 'value'; value: number } | { kind: 'below-threshold' } | { kind: 'unavailable' }

export type DirectoryMetricsNotice = 'under_review' | 'collecting'

export function directoryMetricsNotice(metrics: DirectoryMetrics | null | undefined): DirectoryMetricsNotice | null {
  if (metrics?.status === 'under_review' || metrics?.status === 'collecting') return metrics.status
  return null
}

export function directoryUsers(metrics: DirectoryMetrics | null | undefined): DirectoryCount {
  if (!metrics || directoryMetricsNotice(metrics)) return { kind: 'unavailable' }
  if (metrics.users_7d !== null) return { kind: 'value', value: metrics.users_7d }
  return metrics.status === 'insufficient' ? { kind: 'below-threshold' } : { kind: 'unavailable' }
}

export function directoryRequests(metrics: DirectoryMetrics | null | undefined): DirectoryCount {
  if (!metrics || directoryMetricsNotice(metrics) || metrics.requests_7d === null) return { kind: 'unavailable' }
  return { kind: 'value', value: metrics.requests_7d }
}

const API_STYLE_NAMES: Record<DirectoryApiStyle, string> = {
  openai: 'OpenAI',
  'openai-responses': 'OpenAI Responses',
  claude: 'Claude',
  gemini: 'Gemini',
}

export function directoryApiStyleName(style: DirectoryApiStyle): string {
  return API_STYLE_NAMES[style]
}

export function directorySecondaryApiStyles(site: DirectorySite): DirectoryApiStyle[] {
  return site.endpoints
    .map((endpoint) => endpoint.api_style)
    .filter((style, index, styles) => style !== site.primary_api_style && styles.indexOf(style) === index)
}

export function directoryReportContentId(siteId: string): string {
  return `provider-directory:${siteId}`
}

export type DirectoryModelMetricRow = { modelId: string; nickname?: string; metrics?: DirectoryModelMetrics }

export function directoryModelMetricRows(
  site: DirectorySiteDetail,
  metrics: DirectoryModelMetrics[]
): DirectoryModelMetricRow[] {
  const byId = new Map(metrics.map((item) => [item.model_id, item]))
  const rows: DirectoryModelMetricRow[] = []
  const seen = new Set<string>()
  const primary = site.endpoints.filter((endpoint) => endpoint.api_style === site.primary_api_style)
  const others = site.endpoints.filter((endpoint) => endpoint.api_style !== site.primary_api_style)
  for (const endpoint of [...primary, ...others]) {
    for (const model of endpoint.models) {
      if (seen.has(model.model_id)) continue
      seen.add(model.model_id)
      rows.push({ modelId: model.model_id, nickname: model.nickname, metrics: byId.get(model.model_id) })
    }
  }
  for (const item of metrics) {
    if (!seen.has(item.model_id)) rows.push({ modelId: item.model_id, metrics: item })
  }
  return rows
}

export type DirectoryModelMetricValues = {
  ttft: string | null
  successRate: string | null
  errorRate: string | null
  speed: string | null
}

export function formatDirectoryModelMetrics(
  metrics: DirectoryModelMetrics | undefined,
  locale: string
): DirectoryModelMetricValues {
  const rate = metrics?.success_rate
  const p50 = metrics?.ttft_p50_ms
  const p90 = metrics?.ttft_p90_ms
  const tps = metrics?.tps_p50
  return {
    ttft:
      p50 != null || p90 != null
        ? `${p50 != null ? formatDuration(p50) : '—'} / ${p90 != null ? formatDuration(p90) : '—'}`
        : null,
    successRate: rate != null ? formatPercent(rate, locale) : null,
    errorRate: rate != null ? formatPercent(1 - rate, locale) : null,
    speed: tps != null ? `${tps.toFixed(tps >= 100 ? 0 : 1)} tok/s` : null,
  }
}

export function formatCompactNumber(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(value)
}

export function formatPercent(rate: number, locale: string): string {
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(rate)
}

export function formatDuration(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(ms >= 10_000 ? 0 : 1)} s` : `${Math.round(ms)} ms`
}
