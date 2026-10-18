import { fetchOllamaModels, type JsonTransport, looksLikeEmbeddingModel } from '@shared/models/ollama-models'
import { ModelProviderEnum, type ProviderModelInfo } from '@shared/types'

export { looksLikeEmbeddingModel } from '@shared/models/ollama-models'

import { z } from 'zod'
import { getServiceBaseUrl, type LocalServiceProviderId } from './services'

export type LocalServiceModelKind = 'chat' | 'embedding'

export interface LocalServiceModel {
  modelId: string
  kind: LocalServiceModelKind
  capabilities?: ProviderModelInfo['capabilities']
  contextWindow?: number
  /** Absent when the service doesn't report it; the UI shows "unknown" rather than an estimate. */
  sizeBytes?: number
  /** Absent when the service doesn't report it. */
  loaded?: boolean
}

export type LocalServiceSnapshot = { status: 'connected'; models: LocalServiceModel[] } | { status: 'unreachable' }

export type LocalServiceTransport = JsonTransport

const DEFAULT_TIMEOUT_MS = 4000

const OllamaPsSchema = z.object({ models: z.array(z.object({ name: z.string() })) })
const LMStudioModelsSchema = z.object({
  data: z.array(z.object({ id: z.string(), type: z.string().optional(), state: z.string().optional() })),
})
const OpenAIModelsSchema = z.object({ data: z.array(z.object({ id: z.string() })) })

async function readOllama(baseUrl: string, transport: LocalServiceTransport, signal: AbortSignal) {
  const models = await fetchOllamaModels(baseUrl, transport, signal)
  const loadedNames = await transport
    .getJson(`${baseUrl}/api/ps`, signal)
    .then((value) => new Set(OllamaPsSchema.parse(value).models.map((model) => model.name)))
    .catch(() => undefined)
  return models.map(
    (model): LocalServiceModel => ({
      modelId: model.modelId,
      kind: model.type === 'embedding' ? 'embedding' : 'chat',
      capabilities: model.capabilities,
      contextWindow: model.contextWindow,
      sizeBytes: model.sizeBytes,
      loaded: loadedNames?.has(model.modelId),
    })
  )
}

async function readLMStudio(baseUrl: string, transport: LocalServiceTransport, signal: AbortSignal) {
  const detailed = await transport
    .getJson(`${baseUrl}/api/v0/models`, signal)
    .then((value) => LMStudioModelsSchema.parse(value))
    .catch(() => undefined)
  if (detailed) {
    return detailed.data.map(
      (model): LocalServiceModel => ({
        modelId: model.id,
        kind: model.type === 'embeddings' ? 'embedding' : 'chat',
        loaded: model.state ? model.state === 'loaded' : undefined,
      })
    )
  }
  const basic = OpenAIModelsSchema.parse(await transport.getJson(`${baseUrl}/v1/models`, signal))
  return basic.data.map(
    (model): LocalServiceModel => ({
      modelId: model.id,
      kind: looksLikeEmbeddingModel(model.id) ? 'embedding' : 'chat',
    })
  )
}

/** Connection state and models of an Ollama or LM Studio service at `apiHost`. */
export async function fetchLocalServiceSnapshot(
  providerId: LocalServiceProviderId,
  apiHost: string,
  transport: LocalServiceTransport,
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<LocalServiceSnapshot> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const baseUrl = getServiceBaseUrl(apiHost)
    const models =
      providerId === ModelProviderEnum.Ollama
        ? await readOllama(baseUrl, transport, controller.signal)
        : await readLMStudio(baseUrl, transport, controller.signal)
    return { status: 'connected', models }
  } catch {
    return { status: 'unreachable' }
  } finally {
    clearTimeout(timer)
  }
}
