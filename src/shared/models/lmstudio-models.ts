import { z } from 'zod'
import type { ProviderModelInfo } from '../types'
import type { JsonTransport } from './ollama-models'

const modelsSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      type: z.string().optional(),
      state: z.string().optional(),
      max_context_length: z.number().int().positive().optional().catch(undefined),
      capabilities: z.array(z.string()).optional().catch(undefined),
    })
  ),
})

/** Capabilities from the REST model type and its capability list; unknown when neither says anything. */
function readCapabilities(type: string | undefined, reported: readonly string[] | undefined) {
  if (reported === undefined && type !== 'vlm') return undefined
  const capabilities: NonNullable<ProviderModelInfo['capabilities']> = []
  if (type === 'vlm') capabilities.push('vision')
  if (reported?.includes('tool_use')) capabilities.push('tool_use')
  return capabilities
}

/** Installed models from LM Studio's REST API `/api/v0/models`, which reports type, load state and context length. */
export async function fetchLMStudioModels(
  baseUrl: string,
  transport: JsonTransport,
  signal: AbortSignal
): Promise<(ProviderModelInfo & { loaded?: boolean })[]> {
  const { data } = modelsSchema.parse(await transport.getJson(`${baseUrl}/api/v0/models`, signal))
  return data.map((model) => {
    const embedding = model.type === 'embeddings'
    const capabilities = embedding ? undefined : readCapabilities(model.type, model.capabilities)
    return {
      modelId: model.id,
      type: embedding ? ('embedding' as const) : ('chat' as const),
      ...(capabilities !== undefined ? { capabilities } : {}),
      ...(model.max_context_length !== undefined ? { contextWindow: model.max_context_length } : {}),
      ...(model.state ? { loaded: model.state === 'loaded' } : {}),
    }
  })
}
