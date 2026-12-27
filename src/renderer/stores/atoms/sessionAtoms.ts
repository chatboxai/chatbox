import { atomWithStorage, createJSONStorage } from 'jotai/utils'

const browserStorage = createJSONStorage<string | null>()
const currentSessionStorage = {
  ...browserStorage,
  setItem: (key: string, value: string | null) => {
    try {
      return browserStorage.setItem(key, value)
    } catch (error) {
      if (!(error instanceof DOMException) || error.name !== 'QuotaExceededError') throw error
      console.warn('Could not persist the current session: browser storage quota exceeded')
    }
  },
}

/** localStorage key holding the last opened session for startup restore. */
export const LAST_SESSION_ID_STORAGE_KEY = '_currentSessionIdCachedAtom'

/**
 * The last session the user opened, persisted for startup restore. The session on screen comes from
 * the route (`getRouteSessionId` / `useRouteSessionId` in `@/navigation`).
 */
export const currentSessionIdAtom = atomWithStorage<string | null>(
  LAST_SESSION_ID_STORAGE_KEY,
  null,
  currentSessionStorage
)
