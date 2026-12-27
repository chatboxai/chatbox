/** Model-list entries rarely state their type; embedding models are recognizable by id or architecture family. */
export function looksLikeEmbeddingModel(modelId: string, families: readonly string[] = []): boolean {
  return /embed/i.test(modelId) || families.some((family) => /bert/i.test(family))
}
