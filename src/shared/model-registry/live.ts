import { setRuntimeRegistry } from './enrich'
import { applyRegistryOverlays } from './legacy-overrides'
import { MODELS_DEV_SNAPSHOT } from './snapshot.generated'
import { transformFullResponse } from './transform'
import type { ModelRegistryData, ModelsDevResponse } from './types'
import type { FetchImplementation } from '../request/request'

export const MODELS_DEV_API_URL = 'https://models.dev/api.json'
export const MODEL_REGISTRY_CACHE_KEY = 'model-registry-cache-v2'
const CACHE_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000 // 7 days
/** Skip another models.dev fetch for unknown model ids after a recent attempt. */
export const UNKNOWN_MODEL_REFRESH_COOLDOWN_MS = 60 * 60 * 1000 // 1 hour
const FETCH_TIMEOUT_MS = 15_000 // 15 seconds

/** Host storage for the fetched catalog, kept as one serialized string under one key. */
export interface ModelRegistryCacheStore {
  get(key: string): Promise<string | null>
  set(key: string, value: string): Promise<void>
}

export interface ModelRegistryLoaderOptions {
  cache: ModelRegistryCacheStore
  /** Defaults to the global `fetch`. */
  fetch?: FetchImplementation
}

interface CacheEntry {
  data: ModelRegistryData
  timestamp: number
}

export interface ModelRegistryLoader {
  /** Memory cache, else the build-time snapshot. */
  getRegistrySync(): ModelRegistryData
  /** Registry data, fetching models.dev when the 7-day cache is stale or missing. */
  getRegistry(): Promise<ModelRegistryData>
  /** Fetches models.dev and updates every cache. Concurrent calls share one request. */
  fetchAndUpdateRegistry(fallbackData?: ModelRegistryData): Promise<ModelRegistryData>
  /** Applies the cached catalog, then fetches in the background when it is stale. */
  prefetchModelRegistry(): Promise<void>
  /**
   * Fetches models.dev even when the cache is still valid, for a lookup that missed a model id. Joins
   * an in-flight fetch and returns `null` during the cooldown after a recent attempt.
   */
  requestUnknownModelRegistryRefresh(): Promise<ModelRegistryData> | null
  /** Fetches models.dev ignoring the cache. */
  forceRefreshRegistry(): Promise<ModelRegistryData>
  subscribeRegistry(listener: () => void): () => void
  getRegistryVersion(): number
}

/**
 * Keeps the process-wide models.dev registry (`setRuntimeRegistry`) current from a host cache and the
 * models.dev API. Each host process creates one loader.
 */
export function createModelRegistryLoader(options: ModelRegistryLoaderOptions): ModelRegistryLoader {
  const { cache } = options
  let memoryCache: ModelRegistryData | null = null
  let fetchPromise: Promise<ModelRegistryData> | null = null
  let lastNetworkAttemptAt = 0
  let registryVersion = 0
  const listeners = new Set<() => void>()

  function applyRegistry(data: ModelRegistryData): ModelRegistryData {
    const overlaidData = applyRegistryOverlays(data)
    memoryCache = overlaidData
    setRuntimeRegistry(overlaidData)
    registryVersion += 1
    for (const listener of listeners) listener()
    return overlaidData
  }

  async function readCache(): Promise<CacheEntry | null> {
    try {
      const cached = await cache.get(MODEL_REGISTRY_CACHE_KEY)
      if (!cached) return null
      return JSON.parse(cached) as CacheEntry
    } catch {
      return null
    }
  }

  async function writeCache(data: ModelRegistryData): Promise<void> {
    try {
      const entry: CacheEntry = { data, timestamp: Date.now() }
      await cache.set(MODEL_REGISTRY_CACHE_KEY, JSON.stringify(entry))
    } catch {
      // storage might be unavailable or full
    }
  }

  const isCacheValid = (entry: CacheEntry) => Date.now() - entry.timestamp < CACHE_EXPIRY_MS

  function getRegistrySync(): ModelRegistryData {
    if (memoryCache) return memoryCache
    return applyRegistryOverlays(MODELS_DEV_SNAPSHOT)
  }

  function fetchAndUpdateRegistry(fallbackData: ModelRegistryData = getRegistrySync()): Promise<ModelRegistryData> {
    if (fetchPromise) return fetchPromise

    lastNetworkAttemptAt = Date.now()
    fetchPromise = (async () => {
      try {
        const controller = new AbortController()
        const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
        const fetchImpl: FetchImplementation = options.fetch ?? ((url, init) => fetch(url as RequestInfo, init))
        const response = await fetchImpl(MODELS_DEV_API_URL, {
          // DOM and React Native expose compatible signals through different declarations.
          signal: controller.signal as unknown as NonNullable<RequestInit['signal']>,
        })
        clearTimeout(timeoutId)
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`)
        }
        const raw = (await response.json()) as ModelsDevResponse
        const overlaidData = applyRegistry(transformFullResponse(raw))
        await writeCache(overlaidData)
        return overlaidData
      } catch (error) {
        console.warn('[model-registry] Fetch failed, using fallback:', error)
        return applyRegistry(fallbackData)
      } finally {
        fetchPromise = null
      }
    })()

    return fetchPromise
  }

  return {
    getRegistrySync,
    fetchAndUpdateRegistry,
    async getRegistry() {
      if (memoryCache) return memoryCache
      const cached = await readCache()
      if (cached) {
        const overlaidData = applyRegistry(cached.data)
        if (isCacheValid(cached)) return overlaidData
      }
      return fetchAndUpdateRegistry(cached?.data ?? MODELS_DEV_SNAPSHOT)
    },
    async prefetchModelRegistry() {
      const cached = await readCache()
      if (cached) {
        applyRegistry(cached.data)
        if (isCacheValid(cached)) return
      }
      fetchAndUpdateRegistry(cached?.data ?? MODELS_DEV_SNAPSHOT).catch((error: unknown) => {
        console.error('[model-registry] Prefetch failed:', error)
      })
    },
    requestUnknownModelRegistryRefresh() {
      if (fetchPromise) return fetchPromise
      if (lastNetworkAttemptAt > 0 && Date.now() - lastNetworkAttemptAt < UNKNOWN_MODEL_REFRESH_COOLDOWN_MS) {
        return null
      }
      return fetchAndUpdateRegistry()
    },
    async forceRefreshRegistry() {
      const cached = await readCache()
      return fetchAndUpdateRegistry(memoryCache ?? cached?.data ?? MODELS_DEV_SNAPSHOT)
    },
    subscribeRegistry(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getRegistryVersion: () => registryVersion,
  }
}
