/** A loaded instance keeps its context until it is unloaded, so a recent reading stays valid for a while. */
const RUNTIME_CONTEXT_TTL_MS = 30_000

interface RuntimeContextEntry {
  value: number | undefined
  checkedAt: number
}

const entries = new Map<string, RuntimeContextEntry>()
const pending = new Map<string, Promise<number | undefined>>()

function entryKey(providerId: string, modelId: string) {
  return `${providerId}\u0000${modelId}`
}

/**
 * Context the provider's service currently runs the model with. Kept in memory only, since it changes
 * with whoever loaded the model. A read that finds nothing, such as for an unloaded model, or fails
 * keeps the last known value, since a reload usually runs with the same service settings.
 */
export function refreshRuntimeContextWindow(
  providerId: string,
  modelId: string,
  read: () => Promise<number | undefined>
): Promise<number | undefined> {
  const key = entryKey(providerId, modelId)
  const entry = entries.get(key)
  if (entry && Date.now() - entry.checkedAt < RUNTIME_CONTEXT_TTL_MS) return Promise.resolve(entry.value)

  const inFlight = pending.get(key)
  if (inFlight) return inFlight

  const request = Promise.resolve()
    .then(read)
    .catch(() => undefined)
    .then((reading) => {
      const value = reading ?? entries.get(key)?.value
      entries.set(key, { value, checkedAt: Date.now() })
      pending.delete(key)
      return value
    })
  pending.set(key, request)
  return request
}

/** The last runtime context read for the model, if any. */
export function getRuntimeContextWindowSync(providerId: string, modelId: string): number | undefined {
  return entries.get(entryKey(providerId, modelId))?.value
}

export function clearRuntimeContextWindows() {
  entries.clear()
  pending.clear()
}
