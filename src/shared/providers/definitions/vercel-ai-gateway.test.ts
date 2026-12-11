import { describe, expect, it } from 'vitest'
import { vercelAIGatewayProvider } from './vercel-ai-gateway'

describe('Vercel AI Gateway presets', () => {
  it.each(['alibaba/qwen3.7-max', 'alibaba/qwen3.7-plus'])('limits %s output to 64,000 tokens', (modelId) => {
    const model = vercelAIGatewayProvider.defaultSettings?.models?.find((preset) => preset.modelId === modelId)

    expect(model?.maxOutput).toBe(64_000)
  })
})
