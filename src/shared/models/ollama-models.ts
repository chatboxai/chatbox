import { z } from 'zod'
import type { ProviderModelInfo } from '../types'
import type { RequestAdapter } from '../types/adapters'
import { looksLikeEmbeddingModel } from './model-type'

export interface JsonTransport {
  getJson(url: string, signal: AbortSignal): Promise<unknown>
  postJson(url: string, body: unknown, signal: AbortSignal): Promise<unknown>
}

/** Reads JSON through the app's request adapter so service calls use the same transport as provider requests. */
export function createJsonTransport(request: RequestAdapter, useProxy?: boolean): JsonTransport {
  const parse = async (response: Response) => {
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return (await response.json()) as unknown
  }
  return {
    getJson: async (url, signal) => parse(await request.apiRequest({ url, method: 'GET', useProxy, signal, retry: 0 })),
    postJson: async (url, body, signal) =>
      parse(
        await request.apiRequest({
          url,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          useProxy,
          signal,
          retry: 0,
        })
      ),
  }
}

const capabilitiesSchema = z.array(z.string()).optional().catch(undefined)
const contextSchema = z.number().int().positive().optional().catch(undefined)
const tagsSchema = z.object({
  models: z.array(
    z.object({
      name: z.string(),
      size: z.number().optional(),
      capabilities: capabilitiesSchema,
      details: z
        .object({
          family: z.string().optional(),
          families: z.array(z.string()).nullable().optional(),
          context_length: contextSchema,
        })
        .optional(),
    })
  ),
})
const showSchema = z.object({
  capabilities: capabilitiesSchema,
  model_info: z.record(z.string(), z.unknown()).optional(),
  parameters: z.string().optional(),
})

const psSchema = z.object({ models: z.array(z.object({ name: z.string(), context_length: contextSchema })) })

export interface OllamaModelInfo extends ProviderModelInfo {
  sizeBytes?: number
  /** Whether the model is in memory; undefined when the service doesn't report running models. */
  loaded?: boolean
  /** Context the loaded instance was started with. It changes with whoever loaded the model, so it is not a model fact. */
  runtimeContextWindow?: number
}

/** Context set by the model's `num_ctx` parameter, which applies to OpenAI-compatible requests. */
function configuredContextWindow(parameters: string | undefined): number | undefined {
  const value = parameters?.match(/^num_ctx\s+(\d+)\s*$/m)?.[1]
  return contextSchema.parse(value === undefined ? undefined : Number(value))
}

/** Native metadata describes the installed model, including renamed and quantized variants. */
export async function fetchOllamaModels(
  baseUrl: string,
  transport: JsonTransport,
  signal: AbortSignal
): Promise<OllamaModelInfo[]> {
  const [tags, running] = await Promise.all([
    transport.getJson(`${baseUrl}/api/tags`, signal).then((value) => tagsSchema.parse(value)),
    transport
      .getJson(`${baseUrl}/api/ps`, signal)
      .then((value) => psSchema.parse(value).models)
      .catch(() => undefined),
  ])
  return Promise.all(
    tags.models.map(async (model): Promise<OllamaModelInfo> => {
      const details = await transport
        .postJson(`${baseUrl}/api/show`, { model: model.name }, signal)
        .then((value) => showSchema.parse(value))
        .catch(() => undefined)
      const reported = model.capabilities ?? details?.capabilities
      const info = details?.model_info
      const architecture = info?.['general.architecture']
      const architectureWindow =
        model.details?.context_length ??
        (typeof architecture === 'string' ? contextSchema.parse(info?.[`${architecture}.context_length`]) : undefined)
      const configuredWindow = configuredContextWindow(details?.parameters)
      const contextWindow =
        configuredWindow === undefined || architectureWindow === undefined
          ? (configuredWindow ?? architectureWindow)
          : Math.min(configuredWindow, architectureWindow)
      const runningEntry = running?.find((entry) => entry.name === model.name)
      const families = [model.details?.family, ...(model.details?.families ?? [])].filter(
        (value): value is string => !!value
      )
      const embedding = reported ? reported.includes('embedding') : looksLikeEmbeddingModel(model.name, families)
      const capabilities: ProviderModelInfo['capabilities'] = reported === undefined ? undefined : []
      if (reported?.includes('tools')) capabilities?.push('tool_use')
      if (reported?.includes('thinking')) capabilities?.push('reasoning')
      if (reported?.includes('vision')) capabilities?.push('vision')
      return {
        modelId: model.name,
        type: embedding ? ('embedding' as const) : ('chat' as const),
        capabilities,
        contextWindow,
        sizeBytes: model.size,
        loaded: running === undefined ? undefined : runningEntry !== undefined,
        runtimeContextWindow: runningEntry?.context_length,
      }
    })
  )
}

/** Context of the model's running instance from `/api/ps`; undefined while the model is not loaded. */
export async function fetchOllamaRuntimeContextWindow(
  baseUrl: string,
  transport: JsonTransport,
  modelId: string,
  signal: AbortSignal
): Promise<number | undefined> {
  const { models } = psSchema.parse(await transport.getJson(`${baseUrl}/api/ps`, signal))
  return models.find((entry) => entry.name === modelId)?.context_length
}
