import { describe, expect, it } from 'vitest'
import { findModelInRegistry } from '../../model-registry/enrich'
import { getModelsDevProviderId } from '../../model-registry/provider-mapping'
import type { ProviderModelRegistry } from '../../model-registry/types'
import { getProviderDefinition, getSystemProviders } from '../index'
import { longCatProvider } from './longcat'
import { sinoGateProvider } from './sinogate'
import { tencentHunyuanProvider } from './tencent-hunyuan'
import { xiaomiMiMoProvider } from './xiaomi-mimo'
import { zhipuGLMCodingPlanProvider } from './zhipu-glm-coding-plan'

describe('Tencent Hunyuan / Xiaomi MiMo / LongCat / GLM Coding Plan definitions', () => {
  it('registers Tencent Hunyuan provider with correct default settings', () => {
    expect(getProviderDefinition('tencent-hunyuan')).toBeDefined()
    expect(tencentHunyuanProvider.id).toBe('tencent-hunyuan')
    expect(tencentHunyuanProvider.defaultSettings?.apiHost).toBe('https://api.hunyuan.cloud.tencent.com/v1')
    expect(tencentHunyuanProvider.defaultSettings?.models?.length).toBeGreaterThan(0)
  })

  it('registers Xiaomi MiMo provider with correct default settings', () => {
    expect(getProviderDefinition('xiaomi-mimo')).toBeDefined()
    expect(xiaomiMiMoProvider.id).toBe('xiaomi-mimo')
    expect(xiaomiMiMoProvider.defaultSettings?.apiHost).toBe('https://api.xiaomimimo.com/v1')
    expect(xiaomiMiMoProvider.defaultSettings?.models?.map((m) => m.modelId)).toContain('mimo-v2.5-pro')
  })

  it('registers LongCat provider with correct default settings', () => {
    expect(getProviderDefinition('longcat')).toBeDefined()
    expect(longCatProvider.id).toBe('longcat')
    expect(longCatProvider.defaultSettings?.apiHost).toBe('https://api.longcat.chat/openai/v1')
    expect(longCatProvider.defaultSettings?.models?.map((m) => m.modelId)).toContain('LongCat-2.0')
  })

  it('registers SinoGate provider with correct default settings', () => {
    expect(getProviderDefinition('sinogate')).toBeDefined()
    expect(sinoGateProvider.id).toBe('sinogate')
    expect(sinoGateProvider.defaultSettings?.apiHost).toBe('https://api.sinogate.ai/v1')
    expect(sinoGateProvider.defaultSettings?.models?.map((m) => m.modelId)).toContain('deepseek-v4-1-flash-261017')
  })

  it('registers Zhipu GLM Coding Plan provider with correct default settings', () => {
    expect(getProviderDefinition('zhipu-glm-coding-plan')).toBeDefined()
    expect(zhipuGLMCodingPlanProvider.id).toBe('zhipu-glm-coding-plan')
    expect(zhipuGLMCodingPlanProvider.defaultSettings?.apiHost).toBe('https://open.bigmodel.cn/api/coding/paas/v4')
    expect(zhipuGLMCodingPlanProvider.defaultSettings?.models?.map((m) => m.modelId)).toContain('glm-5.3')
  })

  it('keeps GLM Coding Plan out of models.dev enrichment', () => {
    // This provider ships its own verified catalog. findModelInRegistry() treats
    // '.' and '-' as prefix boundaries, so a catalog that lacks glm-5.3 /
    // glm-5-turbo would collapse both ids onto 'glm-5' and overwrite their
    // contextWindow; the provider must stay out of the models.dev mapping.
    expect(zhipuGLMCodingPlanProvider.modelsDevProviderId).toBeUndefined()
    expect(getModelsDevProviderId(zhipuGLMCodingPlanProvider.id)).toBeUndefined()

    const zhipuCatalog: ProviderModelRegistry = {
      'glm-5': { modelId: 'glm-5', type: 'chat', capabilities: [], contextWindow: 200_000, maxOutput: 128_000 },
    }
    expect(findModelInRegistry('glm-5.3', zhipuCatalog)?.modelId).toBe('glm-5')
    expect(findModelInRegistry('glm-5-turbo', zhipuCatalog)?.modelId).toBe('glm-5')
  })

  it('includes all four new providers in system providers list', () => {
    const systemProviderIds = getSystemProviders().map((p) => p.id)
    expect(systemProviderIds).toContain('tencent-hunyuan')
    expect(systemProviderIds).toContain('xiaomi-mimo')
    expect(systemProviderIds).toContain('longcat')
    expect(systemProviderIds).toContain('sinogate')
    expect(systemProviderIds).toContain('zhipu-glm-coding-plan')
  })
})
