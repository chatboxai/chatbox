import { describe, expect, it } from 'vitest'
import { cheapLLMProvider } from './cheapllm'

describe('cheapLLMProvider', () => {
  it('uses the current CheapLLM models as curated defaults', () => {
    expect(cheapLLMProvider.curatedModelIds).toEqual([
      'deepseek-v4.1-flash-1017',
      'deepseek-v4.1-flash-1214',
      'deepseek-v4.1-flash-1214-tee',
      'qwen4-35b-a3b',
    ])
    expect(cheapLLMProvider.defaultSettings?.apiHost).toBe('https://cheapllm.shop/v1')
    expect(cheapLLMProvider.defaultSettings?.models?.map((model) => model.modelId)).toEqual(
      cheapLLMProvider.curatedModelIds
    )
  })
})
