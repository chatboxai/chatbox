import OpenAICompatible, { type OpenAICompatibleSettings } from '../../../models/openai-compatible'
import type { ModelDependencies } from '../../../types/adapters'

export const CHASELUX_API_HOST = 'https://chaselux.com/v1'

interface Options extends OpenAICompatibleSettings {}

export default class ChaseLux extends OpenAICompatible {
  public name = 'ChaseLux'
  public options: Options

  constructor(options: Omit<Options, 'apiHost'> & { apiHost?: string }, dependencies: ModelDependencies) {
    const apiHost = options.apiHost || CHASELUX_API_HOST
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
