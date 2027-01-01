import { z } from 'zod'
import { normalizeModelCapabilities } from '../../../models/capability-vocabulary'
import OpenAICompatible from '../../../models/openai-compatible'
import type { ProviderModelInfo } from '../../../types'

const modelSchema = z.object({
  id: z.string().trim().min(1),
  service_mode: z.enum(['priority', 'serverless']),
  display_name: z.string().optional().catch(undefined),
  context_window: z.number().int().positive().optional().catch(undefined),
  max_output_tokens: z.number().int().positive().optional().catch(undefined),
  capabilities: z.array(z.string()).optional().catch(undefined),
})

export default class Hostlinku extends OpenAICompatible {
  public name = 'Hostlinku'

  public async listModels(): Promise<ProviderModelInfo[]> {
    const { apiHost, apiKey, useProxy } = this.options
    if (!apiKey) return []

    const response = await this.dependencies.request.apiRequest({
      url: `${apiHost}/models`,
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
      useProxy,
    })
    const catalog = await response.json()
    if (!Array.isArray(catalog?.data)) return []

    // The top-level service_mode describes the key. Each model has its own tier.
    const models = new Map<string, ProviderModelInfo>()
    for (const entry of catalog.data) {
      const parsed = modelSchema.safeParse(entry)
      if (!parsed.success || models.has(parsed.data.id)) continue

      const model = parsed.data
      models.set(model.id, {
        modelId: model.id,
        nickname: model.display_name,
        type: 'chat',
        contextWindow: model.context_window,
        maxOutput: model.max_output_tokens,
        capabilities: normalizeModelCapabilities(
          model.capabilities?.map((tag) => (tag === 'function_calling' ? 'tool_use' : tag))
        ),
      })
    }
    return [...models.values()]
  }
}
