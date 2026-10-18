import { createJsonTransport } from '@shared/models/ollama-models'
import type { ProviderSettings } from '@shared/types'
import { parseKnowledgeBaseModelString } from '@shared/utils/knowledge-base-model-parser'
import { useQueries, useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createModelDependencies } from '@/adapters/RendererModelDependencies'
import platform from '@/platform'
import { settingsStore } from '@/settings-runtime'
import { mergeProviderSettings } from '@/stores/providerSettings'
import { useSettingsStore } from '@/stores/settingsStore'
import { fetchLocalServiceSnapshot, type LocalServiceSnapshot } from './client'
import { mergeServiceModels, serviceModelsChanged } from './provider-models'
import { LOCAL_SERVICES, type LocalServiceDefinition, type LocalServiceProviderId } from './services'

export function getServiceApiHost(service: LocalServiceDefinition, settings: ProviderSettings | undefined) {
  return settings?.apiHost?.trim() || service.defaultApiHost
}

/** A saved address or model list records configuration, even before any models are installed. */
export function isServiceConfigured(settings: ProviderSettings | undefined) {
  return settings?.models !== undefined || !!settings?.apiHost?.trim()
}

async function probe(service: LocalServiceDefinition, apiHost: string, useProxy?: boolean) {
  const dependencies = await createModelDependencies()
  return fetchLocalServiceSnapshot(service.providerId, apiHost, createJsonTransport(dependencies.request, useProxy))
}

/** Saves the service's models into its provider settings, shared with the Model Provider page. */
export function saveServiceModels(service: LocalServiceDefinition, snapshot: LocalServiceSnapshot, apiHost?: string) {
  if (snapshot.status !== 'connected') return
  const current = settingsStore.getState().providers?.[service.providerId]
  if (!apiHost && !serviceModelsChanged(current?.models, snapshot.models)) return
  settingsStore.setState((state) =>
    mergeProviderSettings(state, service.providerId, (prev) => ({
      ...(apiHost ? { apiHost } : {}),
      models: mergeServiceModels(prev?.models, snapshot.models),
    }))
  )
}

export const localServiceQueryKey = (providerId: LocalServiceProviderId, apiHost: string, useProxy?: boolean) =>
  ['local-service-snapshot', providerId, apiHost, useProxy] as const

export interface ServiceStatus {
  service: LocalServiceDefinition
  apiHost: string
  snapshot: LocalServiceSnapshot | undefined
  isChecking: boolean
  refresh: () => void
}

/**
 * Live connection state and models of every configured service. Models the service reports are
 * added to its provider list so model pickers and knowledge bases can use them.
 */
export function useLocalServiceStatuses(
  providerSettings: Record<string, ProviderSettings | undefined>
): ServiceStatus[] {
  const services = LOCAL_SERVICES.filter((service) => isServiceConfigured(providerSettings[service.providerId]))
  const queries = useQueries({
    queries: services.map((service) => {
      const settings = providerSettings[service.providerId]
      const apiHost = getServiceApiHost(service, settings)
      return {
        queryKey: localServiceQueryKey(service.providerId, apiHost, settings?.useProxy),
        queryFn: async () => {
          const snapshot = await probe(service, apiHost, settings?.useProxy)
          const current = settingsStore.getState().providers?.[service.providerId]
          if (
            isServiceConfigured(current) &&
            getServiceApiHost(service, current) === apiHost &&
            current?.useProxy === settings?.useProxy
          ) {
            saveServiceModels(service, snapshot)
          }
          return snapshot
        },
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        retry: false,
      }
    }),
  })
  return services.map((service, index) => ({
    service,
    apiHost: getServiceApiHost(service, providerSettings[service.providerId]),
    snapshot: queries[index].data,
    isChecking: queries[index].isFetching,
    refresh: () => void queries[index].refetch(),
  }))
}

export type DiscoveryState =
  | { phase: 'checking'; checkingProviderId: LocalServiceProviderId }
  | { phase: 'done'; found: Array<{ service: LocalServiceDefinition; modelCount: number }> }

/**
 * Checks the default local address of every service that isn't connected yet. Runs when the page opens
 * and on `recheck()`; reports which service is being checked so the page can show progress.
 */
export function useLocalServiceDiscovery(providerSettings: Record<string, ProviderSettings | undefined>) {
  const [state, setState] = useState<DiscoveryState | null>(null)
  const [run, setRun] = useState(0)
  const settingsRef = useRef(providerSettings)
  settingsRef.current = providerSettings

  // biome-ignore lint/correctness/useExhaustiveDependencies: `run` changes on recheck() to start a new pass
  useEffect(() => {
    let cancelled = false
    const candidates = LOCAL_SERVICES.filter((service) => !isServiceConfigured(settingsRef.current[service.providerId]))
    const found: Array<{ service: LocalServiceDefinition; modelCount: number }> = []
    void (async () => {
      for (const service of candidates) {
        if (cancelled) return
        setState({ phase: 'checking', checkingProviderId: service.providerId })
        const snapshot = await probe(service, service.defaultApiHost)
        if (snapshot.status === 'connected') found.push({ service, modelCount: snapshot.models.length })
      }
      if (!cancelled) setState({ phase: 'done', found })
    })()
    return () => {
      cancelled = true
    }
  }, [run])

  const recheck = useCallback(() => setRun((value) => value + 1), [])
  return { state, recheck, run }
}

/** Connects a discovered service at its default address, the same as adding it on the Model Provider page. */
export async function connectDiscoveredService(service: LocalServiceDefinition) {
  const snapshot = await probe(service, service.defaultApiHost)
  if (snapshot.status !== 'connected') return snapshot
  saveServiceModels(service, snapshot, service.defaultApiHost)
  return snapshot
}

/** How many knowledge bases use each embedding model, keyed by `providerId:modelId`. */
export function useKnowledgeBaseEmbeddingUsage(): Map<string, number> {
  const query = useQuery({
    queryKey: ['local-models', 'knowledge-base-embedding-usage'],
    queryFn: async () => {
      try {
        return await platform.getKnowledgeBaseController().list()
      } catch {
        return []
      }
    },
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  })
  return useMemo(() => {
    const usage = new Map<string, number>()
    for (const kb of query.data ?? []) {
      if (kb.embeddingModel) usage.set(kb.embeddingModel, (usage.get(kb.embeddingModel) ?? 0) + 1)
    }
    return usage
  }, [query.data])
}

/** Ollama treats `name` and `name:latest` as the same model. */
export function isSameServiceModel(a: string, b: string): boolean {
  const normalize = (id: string) => (id.includes(':') ? id : `${id}:latest`)
  return a === b || normalize(a) === normalize(b)
}

export type ServiceModelAvailability =
  | { state: 'not-service-model' }
  | { state: 'checking'; service: LocalServiceDefinition; modelId: string }
  | { state: 'available'; service: LocalServiceDefinition; modelId: string }
  | { state: 'service-unreachable'; service: LocalServiceDefinition; modelId: string }
  | { state: 'model-missing'; service: LocalServiceDefinition; modelId: string }

/**
 * Whether a knowledge base's `providerId:modelId` model is still served by its Ollama or LM Studio.
 * Other providers report `not-service-model`.
 */
export function useServiceModelAvailability(modelString: string | null | undefined) {
  const parsed = modelString ? parseKnowledgeBaseModelString(modelString) : null
  const modelId = parsed?.modelId
  const service = LOCAL_SERVICES.find((item) => item.providerId === parsed?.providerId)
  const settings = useSettingsStore((state) => (service ? state.providers?.[service.providerId] : undefined))
  const apiHost = service ? getServiceApiHost(service, settings) : ''
  const query = useQuery({
    queryKey: service
      ? localServiceQueryKey(service.providerId, apiHost, settings?.useProxy)
      : ['local-service-snapshot', 'none'],
    queryFn: () => (service ? probe(service, apiHost, settings?.useProxy) : Promise.resolve(null)),
    enabled: !!service && !!modelId,
    staleTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  })
  let availability: ServiceModelAvailability
  if (!service || !modelId) availability = { state: 'not-service-model' }
  else if (!query.data) availability = { state: 'checking', service, modelId }
  else if (query.data.status === 'unreachable') availability = { state: 'service-unreachable', service, modelId }
  else if (query.data.models.some((model) => isSameServiceModel(model.modelId, modelId)))
    availability = { state: 'available', service, modelId }
  else availability = { state: 'model-missing', service, modelId }
  return { availability, recheck: () => void query.refetch(), isChecking: query.isFetching }
}
