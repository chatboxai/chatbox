import { getAllProviders, getProviderDefinition } from '../providers/registry'

/**
 * Get the models.dev provider ID a Chatbox provider declares (`modelsDevProviderId`).
 * Returns undefined for providers without a models.dev catalog.
 */
export function getModelsDevProviderId(chatboxProviderId: string): string | undefined {
  return getProviderDefinition(chatboxProviderId)?.modelsDevProviderId
}

/**
 * Get all registered Chatbox provider IDs that map to a given models.dev provider ID.
 */
export function getChatboxProviderIds(modelsDevProviderId: string): string[] {
  return getAllProviders()
    .filter((definition) => definition.modelsDevProviderId === modelsDevProviderId)
    .map((definition) => definition.id)
}

/** models.dev provider ID → Chatbox provider IDs, for every registered provider that declares one. */
export function getModelsDevProviderGroups(): Map<string, string[]> {
  const groups = new Map<string, string[]>()
  for (const definition of getAllProviders()) {
    const modelsDevId = definition.modelsDevProviderId
    if (!modelsDevId) continue
    const ids = groups.get(modelsDevId) ?? []
    ids.push(definition.id)
    groups.set(modelsDevId, ids)
  }
  return groups
}
