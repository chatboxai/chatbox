import { z } from 'zod'

export const DIRECTORY_API_STYLES = ['openai', 'openai-responses', 'claude', 'gemini'] as const

export type DirectoryApiStyle = (typeof DIRECTORY_API_STYLES)[number]

function lenientArray<T extends z.ZodType>(schema: T) {
  return z
    .array(z.unknown())
    .catch([])
    .transform((items) =>
      items.flatMap((item) => {
        const result = schema.safeParse(item)
        return result.success ? [result.data as z.output<T>] : []
      })
    )
}

const optionalText = z
  .string()
  .nullish()
  .transform((value) => value?.trim() || undefined)

const WEB_URL_PATTERN = /^https?:\/\/[^\s/?#@\\]+(?:[/?#][^\s]*)?$/i

const optionalWebUrl = optionalText.transform((value) => (value && WEB_URL_PATTERN.test(value) ? value : undefined))

const optionalNumber = z
  .number()
  .nullish()
  .catch(null)
  .transform((value) => value ?? null)

export const DirectoryModelSchema = z.object({
  model_id: z.string().trim().min(1),
  nickname: optionalText,
  capabilities: z.array(z.string()).nullish().catch(null),
  context_window: optionalNumber,
  max_output: optionalNumber,
})

export const DirectoryListEndpointSchema = z.object({
  api_style: z.enum(DIRECTORY_API_STYLES),
  api_host: z.string().trim().min(1),
  api_path: optionalText,
})

export const DirectoryEndpointSchema = DirectoryListEndpointSchema.extend({
  models: lenientArray(DirectoryModelSchema),
})

export const DirectoryMetricsSchema = z.object({
  status: z.enum(['ok', 'insufficient', 'under_review', 'collecting']).catch('insufficient'),
  users_7d: optionalNumber,
  requests_7d: optionalNumber,
})

const DirectorySiteBaseSchema = z.object({
  id: z.number().int().positive().transform(String),
  name: z.string().trim().min(1),
  logo_url: optionalText,
  description: optionalText,
  website_url: optionalWebUrl,
  api_key_url: optionalWebUrl,
  docs_url: optionalWebUrl,
  primary_api_style: z.enum(DIRECTORY_API_STYLES),
  metrics: DirectoryMetricsSchema.nullish().catch(null),
  updated_at: optionalText.catch(undefined),
})

function hasPrimaryEndpoint(site: {
  primary_api_style: DirectoryApiStyle
  endpoints: { api_style: DirectoryApiStyle }[]
}) {
  return site.endpoints.some((endpoint) => endpoint.api_style === site.primary_api_style)
}

export const DirectorySiteSchema = DirectorySiteBaseSchema.extend({
  endpoints: lenientArray(DirectoryListEndpointSchema),
}).refine(hasPrimaryEndpoint)

export const DirectoryModelMetricsSchema = z.object({
  model_id: z.string().min(1),
  requests: optionalNumber,
  success_rate: optionalNumber,
  success_rate_ci: z.tuple([z.number(), z.number()]).nullish().catch(null),
  ttft_p50_ms: optionalNumber,
  ttft_p90_ms: optionalNumber,
  tps_p50: optionalNumber,
  samples: optionalNumber,
  logged_in_share: optionalNumber,
})

export const DirectorySiteDetailSchema = DirectorySiteBaseSchema.extend({
  endpoints: lenientArray(DirectoryEndpointSchema),
  models: lenientArray(DirectoryModelMetricsSchema),
}).refine(hasPrimaryEndpoint)

export const DirectoryListSchema = z.object({
  sites: lenientArray(DirectorySiteSchema),
  window_end: optionalText.catch(undefined),
})

export const DirectorySiteMatchSchema = z.object({
  site: DirectorySiteDetailSchema.nullable().catch(null),
})

export type DirectoryModel = z.output<typeof DirectoryModelSchema>
export type DirectoryEndpoint = z.output<typeof DirectoryEndpointSchema>
export type DirectoryMetrics = z.output<typeof DirectoryMetricsSchema>
export type DirectorySite = z.output<typeof DirectorySiteSchema>
export type DirectoryModelMetrics = z.output<typeof DirectoryModelMetricsSchema>
export type DirectorySiteDetail = z.output<typeof DirectorySiteDetailSchema>
export type DirectoryList = z.output<typeof DirectoryListSchema>
export type DirectorySiteMatch = z.output<typeof DirectorySiteMatchSchema>
