import OpenAICompatible, { type OpenAICompatibleSettings } from '../../../models/openai-compatible'
import type { ModelDependencies } from '../../../types/adapters'

interface Options extends OpenAICompatibleSettings {}

export default class Thauma extends OpenAICompatible {
  public name = 'Thauma'
  public options: Options

  constructor(options: Options, dependencies: ModelDependencies) {
    const apiHost = options.apiHost || 'https://api.aithauma.com/v1'
    super(
      {
        ...options,
        apiHost,
      },
      dependencies
    )
    this.options = {
      ...options,
      apiHost,
    }
  }
}
