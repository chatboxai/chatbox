import OpenAICompatible, { type OpenAICompatibleSettings } from '../../../models/openai-compatible'
import type { ModelDependencies } from '../../../types/adapters'
import { normalizeOpenAIApiHostAndPath } from '../../../utils/llm_utils'

export default class RapidMLX extends OpenAICompatible {
  public name = 'Rapid-MLX'

  constructor(options: Omit<OpenAICompatibleSettings, 'apiKey'>, dependencies: ModelDependencies) {
    const { apiHost } = normalizeOpenAIApiHostAndPath({ apiHost: options.apiHost })
    super({ ...options, apiKey: '', apiHost }, dependencies)
  }
}
