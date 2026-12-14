import { createModelRegistryLoader } from '@shared/model-registry/live'
import platform from '@/platform'

export { UNKNOWN_MODEL_REFRESH_COOLDOWN_MS } from '@shared/model-registry/live'

const loader = createModelRegistryLoader({
  cache: {
    get: (key) => platform.getStoreBlob(key),
    set: (key, value) => platform.setStoreBlob(key, value),
  },
})

export const {
  getRegistrySync,
  getRegistry,
  fetchAndUpdateRegistry,
  prefetchModelRegistry,
  requestUnknownModelRegistryRefresh,
  forceRefreshRegistry,
  subscribeRegistry,
  getRegistryVersion,
} = loader
