import '../shared/providers/builtin-registration'
import { createModelRegistryLoader } from '../shared/model-registry/live'
import { mainFetch } from './main-fetch'
import { getStoreBlob, setStoreBlob } from './store-node'

/** Main-process models.dev catalog, sharing the renderer's cached catalog file. */
export const mainModelRegistry = createModelRegistryLoader({
  cache: { get: getStoreBlob, set: setStoreBlob },
  fetch: mainFetch,
})
