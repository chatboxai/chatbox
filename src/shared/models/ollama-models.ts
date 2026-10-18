import { z } from 'zod'
import type { ProviderModelInfo } from '../types'
import type { RequestAdapter } from '../types/adapters'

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
})

export function looksLikeEmbeddingModel(modelId: string, families: readonly string[] = []): boolean {
  return /embed/i.test(modelId) || families.some((family) => /bert/i.test(family))
}

/** Native metadata describes the installed model, including renamed and quantized variants. */
export async function fetchOllamaModels(
  baseUrl: string,
  transport: JsonTransport,
  signal: AbortSignal
): Promise<(ProviderModelInfo & { sizeBytes?: number })[]> {
  const tags = tagsSchema.parse(await transport.getJson(`${baseUrl}/api/tags`, signal))
  return Promise.all(
    tags.models.map(async (model) => {
      const details =
        model.capabilities !== undefined && model.details?.context_length !== undefined
          ? undefined
          : await transport
              .postJson(`${baseUrl}/api/show`, { model: model.name }, signal)
              .then((value) => showSchema.parse(value))
              .catch(() => undefined)
      const reported = model.capabilities ?? details?.capabilities
      const info = details?.model_info
      const architecture = info?.['general.architecture']
      const contextWindow =
        model.details?.context_length ??
        (typeof architecture === 'string' ? contextSchema.parse(info?.[`${architecture}.context_length`]) : undefined)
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
      }
    })
  )
}
