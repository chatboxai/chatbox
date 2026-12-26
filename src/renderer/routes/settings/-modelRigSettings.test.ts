import { UNSUPPORTED_SYSTEM_SPEECH } from '@chatbox/core/domain/settings'
import type { Settings } from '@shared/types'
import { ModelProviderEnum } from '@shared/types'
import { describe, expect, test } from 'vitest'
import {
  applyAllPresetsExtension,
  applyAllPresetsSettings,
  customParserTypes,
  effectiveParserType,
  getSlotModelRef,
  isSlotPresetOn,
  PARSER_CUSTOM_FALLBACK,
  SEARCH_CUSTOM_FALLBACK,
  settingsPatchForModelSlot,
} from './-modelRigSettings'
import { runSlotTest } from './-modelRigTest'

function settings(overrides: Partial<Settings> = {}): Settings {
  return {
    extension: {
      webSearch: {
        provider: 'build-in',
      },
    },
    ...overrides,
  } as Settings
}

describe('model rig slot settings', () => {
  test('treats an unset chat model as a Chatbox preset', () => {
    expect(isSlotPresetOn('llm', settings())).toBe(true)
  })

  test('treats a Chatbox AI chat model as a Chatbox preset', () => {
    expect(
      isSlotPresetOn(
        'llm',
        settings({ defaultChatModel: { provider: ModelProviderEnum.ChatboxAI, model: 'chatboxai-4' } })
      )
    ).toBe(true)
  })

  test('treats a third-party chat model as a custom part', () => {
    expect(isSlotPresetOn('llm', settings({ defaultChatModel: { provider: 'openai', model: 'gpt-4.1' } }))).toBe(false)
  })

  test('fast model preset follows the title model', () => {
    expect(isSlotPresetOn('fast', settings())).toBe(true)
    expect(
      isSlotPresetOn(
        'fast',
        settings({
          threadNamingModel: { provider: 'openai', model: 'gpt-4.1-mini' },
          searchTermConstructionModel: { provider: 'openai', model: 'gpt-4.1-mini' },
        })
      )
    ).toBe(false)
  })

  test('writes the fast model into the title model setting', () => {
    expect(settingsPatchForModelSlot('fast', { provider: 'openai', model: 'gpt-4.1-mini' })).toEqual({
      threadNamingModel: { provider: 'openai', model: 'gpt-4.1-mini' },
    })
  })

  test('reads the fast model from the title model setting', () => {
    expect(
      getSlotModelRef(
        'fast',
        settings({
          threadNamingModel: { provider: 'openai', model: 'naming' },
          searchTermConstructionModel: { provider: 'deepseek', model: 'search' },
        })
      )
    ).toEqual({ provider: 'openai', model: 'naming' })
  })

  test('ignores a saved search model when the fast model is automatic', () => {
    const saved = settings({ searchTermConstructionModel: { provider: 'openai', model: 'search' } })
    expect(isSlotPresetOn('fast', saved)).toBe(true)
    expect(getSlotModelRef('fast', saved)).toBeUndefined()
  })

  test('parser and search presets follow the Chatbox-built-in values', () => {
    expect(isSlotPresetOn('parser', settings())).toBe(false)
    expect(isSlotPresetOn('parser', settings(), undefined, 'chatbox-ai')).toBe(true)
    expect(
      isSlotPresetOn(
        'parser',
        settings({ extension: { webSearch: { provider: 'bing' }, documentParser: { type: 'chatbox-ai' } } })
      )
    ).toBe(true)
    expect(
      isSlotPresetOn(
        'parser',
        settings({ extension: { webSearch: { provider: 'bing' }, documentParser: { type: 'local' } } }),
        undefined,
        'chatbox-ai'
      )
    ).toBe(false)
    expect(isSlotPresetOn('search', settings())).toBe(true)
    expect(isSlotPresetOn('search', settings({ extension: { webSearch: { provider: 'tavily' } } }))).toBe(false)
  })

  test('unset parser type follows the platform default', () => {
    expect(effectiveParserType(settings(), 'chatbox-ai')).toBe('chatbox-ai')
    expect(effectiveParserType(settings(), 'local')).toBe('local')
    expect(customParserTypes({ isDesktopLike: false, isMobile: false })).toEqual(['deepseek'])
    expect(customParserTypes({ isDesktopLike: false, isMobile: true })).toEqual(['local', 'deepseek'])
    expect(customParserTypes({ isDesktopLike: true, isMobile: false })).toEqual(['local', 'mineru', 'deepseek'])
  })

  test('image preset follows a missing or Chatbox last-used picture model', () => {
    expect(isSlotPresetOn('image', settings())).toBe(true)
    expect(isSlotPresetOn('image', settings(), { provider: ModelProviderEnum.ChatboxAI, modelId: 'flux' })).toBe(true)
    expect(isSlotPresetOn('image', settings(), { provider: 'openai', modelId: 'gpt-image-1' })).toBe(false)
  })

  test('applying Chatbox presets clears custom models and restores built-in parser and search', () => {
    const current = settings({
      defaultChatModel: { provider: 'openai', model: 'gpt-4.1' },
      extension: {
        webSearch: { provider: 'tavily', tavilyApiKey: 'secret' },
        documentParser: { type: 'mineru' },
      },
    })
    expect(applyAllPresetsSettings()).toEqual({
      defaultChatModel: undefined,
      threadNamingModel: undefined,
      searchTermConstructionModel: undefined,
      ocrModel: undefined,
      defaultEmbeddingModel: undefined,
      defaultRerankModel: undefined,
      voiceInputModel: undefined,
    })
    expect(applyAllPresetsExtension(current).webSearch.provider).toBe('build-in')
    expect(applyAllPresetsExtension(current).documentParser?.type).toBe('chatbox-ai')
    expect(applyAllPresetsExtension(current).webSearch.tavilyApiKey).toBe('secret')
  })

  test('slots without a Chatbox preset stay off', () => {
    expect(isSlotPresetOn('asr', settings())).toBe(false)
    expect(isSlotPresetOn('tts', settings())).toBe(false)
  })

  test('custom fallbacks for parser and search do not require extra keys', () => {
    expect(PARSER_CUSTOM_FALLBACK).toBe('local')
    expect(SEARCH_CUSTOM_FALLBACK).toBe('bing')
  })
})

describe('model rig slot tests', () => {
  test('future slots fail immediately with a coming-soon hint', async () => {
    const result = await runSlotTest('asr', {
      settings: settings(),
      configuredProviderIds: new Set(),
      hasLicense: true,
      isDesktopLike: true,
      pingChat: async () => undefined,
      testMineru: async () => true,
      searchWeb: async () => undefined,
      getSystemSpeechStatus: async () => UNSUPPORTED_SYSTEM_SPEECH,
    })
    expect(result.status).toBe('fail')
    expect(result.error).toMatch(/not available/i)
  })

  test('fast helper auto mode passes without a network ping', async () => {
    const result = await runSlotTest('fast', {
      settings: settings(),
      configuredProviderIds: new Set(),
      hasLicense: false,
      isDesktopLike: true,
      pingChat: () => Promise.reject(new Error('should not ping')),
      testMineru: async () => true,
      searchWeb: async () => undefined,
      getSystemSpeechStatus: async () => UNSUPPORTED_SYSTEM_SPEECH,
    })
    expect(result).toEqual({ status: 'ok', latencyMs: 0 })
  })

  test('automatic chat selection checks configuration without testing an unrelated model', async () => {
    const result = await runSlotTest('llm', {
      settings: settings(),
      configuredProviderIds: new Set(),
      hasLicense: true,
      isDesktopLike: true,
      pingChat: () => Promise.reject(new Error('should not ping')),
      testMineru: async () => true,
      searchWeb: async () => undefined,
      getSystemSpeechStatus: async () => UNSUPPORTED_SYSTEM_SPEECH,
    })
    expect(result).toEqual({ status: 'ok', latencyMs: 0 })
  })

  test('chat slot pings the selected model', async () => {
    const pinged: string[] = []
    const result = await runSlotTest('llm', {
      settings: settings({ defaultChatModel: { provider: 'openai', model: 'gpt-4.1' } }),
      configuredProviderIds: new Set(),
      hasLicense: false,
      isDesktopLike: true,
      pingChat: (provider, model) => {
        pinged.push(`${provider}/${model}`)
        return Promise.resolve()
      },
      testMineru: async () => true,
      searchWeb: async () => undefined,
      getSystemSpeechStatus: async () => UNSUPPORTED_SYSTEM_SPEECH,
    })
    expect(result.status).toBe('ok')
    expect(pinged).toEqual(['openai/gpt-4.1'])
  })

  test('web search built-in requires a license before it searches', async () => {
    const result = await runSlotTest('search', {
      settings: settings(),
      configuredProviderIds: new Set(['openai']),
      hasLicense: false,
      isDesktopLike: true,
      pingChat: async () => undefined,
      testMineru: async () => true,
      searchWeb: async () => undefined,
      getSystemSpeechStatus: async () => UNSUPPORTED_SYSTEM_SPEECH,
    })
    expect(result.status).toBe('fail')
    expect(result.error).toMatch(/not activated/i)
  })

  test('local document parser passes without a network call', async () => {
    const result = await runSlotTest('parser', {
      settings: settings({
        extension: { webSearch: { provider: 'build-in' }, documentParser: { type: 'local' } },
      }),
      configuredProviderIds: new Set(),
      hasLicense: false,
      isDesktopLike: true,
      pingChat: () => Promise.reject(new Error('should not ping')),
      testMineru: async () => true,
      searchWeb: async () => undefined,
      getSystemSpeechStatus: async () => UNSUPPORTED_SYSTEM_SPEECH,
    })
    expect(result).toEqual({ status: 'ok', latencyMs: 0 })
  })
})

describe('DeepSeek document parser', () => {
  function parserDeps(apiKey: string) {
    return {
      settings: settings({
        extension: { webSearch: { provider: 'build-in' }, documentParser: { type: 'deepseek' } },
        providers: { [ModelProviderEnum.DeepSeek]: { apiKey } },
      }),
      configuredProviderIds: new Set<string>(),
      hasLicense: false,
      isDesktopLike: true,
      pingChat: () => Promise.reject(new Error('should not ping')),
      testMineru: () => Promise.reject(new Error('should not test MinerU')),
      searchWeb: async () => undefined,
      getSystemSpeechStatus: async () => UNSUPPORTED_SYSTEM_SPEECH,
    }
  }

  test('requires the DeepSeek model provider key', async () => {
    const result = await runSlotTest('parser', parserDeps(' '))
    expect(result.status).toBe('fail')
    expect(result.error).toBe('DeepSeek API key is missing')
    expect(result.fix).toBe('Add a DeepSeek API key in DeepSeek model provider settings.')
  })

  test('passes with the DeepSeek key without a billed request', async () => {
    expect(await runSlotTest('parser', parserDeps('ds-key'))).toEqual({ status: 'ok', latencyMs: 0 })
  })
})

describe('model configuration availability', () => {
  test.each(['embedding', 'rerank', 'image', 'image-editing'] as const)(
    '%s requires a configured provider despite saved models',
    async (slotId) => {
      const ref = { provider: 'openai', model: 'saved-model' }
      const deps = {
        settings: settings({
          providers: { openai: { apiKey: '', models: [{ modelId: 'saved-model' }] } },
          defaultEmbeddingModel: ref,
          defaultRerankModel: ref,
        }),
        picture: { provider: 'openai', modelId: 'saved-model' },
        configuredProviderIds: new Set<string>(),
        hasLicense: false,
        isDesktopLike: true,
        pingChat: async () => undefined,
        testMineru: async () => true,
        searchWeb: async () => undefined,
        getSystemSpeechStatus: async () => UNSUPPORTED_SYSTEM_SPEECH,
      }
      expect((await runSlotTest(slotId, deps)).status).toBe('fail')
      deps.configuredProviderIds.add('openai')
      expect((await runSlotTest(slotId, deps)).status).toBe('ok')
    }
  )
})

describe('helper model connections', () => {
  test('requires the matching checkbox for image configuration checks', async () => {
    const model = { modelId: 'image', displayName: 'Image', imageEditing: false }
    const deps = {
      settings: settings(),
      picture: { provider: 'openai', modelId: 'image' },
      imageModelGroups: [{ providerId: 'openai', label: 'OpenAI', models: [model] }],
      configuredProviderIds: new Set(['openai']),
      hasLicense: false,
      isDesktopLike: true,
      pingChat: () => Promise.resolve(),
      testMineru: () => Promise.resolve(true),
      searchWeb: () => Promise.resolve(),
      getSystemSpeechStatus: async () => UNSUPPORTED_SYSTEM_SPEECH,
    }
    expect((await runSlotTest('image', deps)).status).toBe('ok')
    expect(await runSlotTest('image-editing', deps)).toMatchObject({
      status: 'fail',
      fix: 'Enable Image Editing for an Image model in Model Provider settings.',
    })
    model.imageEditing = true
    expect((await runSlotTest('image-editing', deps)).status).toBe('ok')
  })
  test('checks the editing provider separately from the generation provider', async () => {
    const deps = {
      settings: settings(),
      picture: { provider: 'generation', modelId: 'generate' },
      pictureEditing: { provider: 'editing', modelId: 'edit' },
      configuredProviderIds: new Set(['generation']),
      hasLicense: false,
      isDesktopLike: true,
      pingChat: () => Promise.resolve(),
      testMineru: () => Promise.resolve(true),
      searchWeb: () => Promise.resolve(),
      getSystemSpeechStatus: async () => UNSUPPORTED_SYSTEM_SPEECH,
    }
    expect((await runSlotTest('image', deps)).status).toBe('ok')
    expect((await runSlotTest('image-editing', deps)).status).toBe('fail')
    deps.configuredProviderIds.add('editing')
    expect((await runSlotTest('image-editing', deps)).status).toBe('ok')
  })
  test.each([
    [undefined, { provider: 'openai', model: 'search' }, []],
    [{ provider: 'openai', model: 'titles' }, { provider: 'openai', model: 'search' }, ['titles']],
    [{ provider: 'openai', model: 'same' }, { provider: 'openai', model: 'same' }, ['same']],
  ])('tests only the selected fast model', async (threadNamingModel, searchTermConstructionModel, expected) => {
    const pinged: string[] = []
    await runSlotTest('fast', {
      settings: settings({ threadNamingModel, searchTermConstructionModel }),
      configuredProviderIds: new Set(['openai']),
      hasLicense: false,
      isDesktopLike: true,
      pingChat: async (_provider, model) => {
        pinged.push(model)
      },
      testMineru: async () => true,
      searchWeb: async () => undefined,
      getSystemSpeechStatus: async () => UNSUPPORTED_SYSTEM_SPEECH,
    })
    expect(pinged).toEqual(expected)
  })
})

describe('voice input configuration', () => {
  const available = {
    engine: 'speech-transcriber' as const,
    available: true,
    localeSupported: true,
    assetsInstalled: true,
  }
  const deps = (overrides: Partial<Settings>, status = UNSUPPORTED_SYSTEM_SPEECH) => ({
    settings: settings(overrides),
    configuredProviderIds: new Set<string>(['fish-audio']),
    hasLicense: false,
    isDesktopLike: true,
    pingChat: async () => undefined,
    testMineru: async () => true,
    searchWeb: async () => undefined,
    getSystemSpeechStatus: async () => status,
  })

  test('automatic mode needs on-device recognition', async () => {
    expect((await runSlotTest('asr', deps({}))).status).toBe('fail')
    expect((await runSlotTest('asr', deps({}, available))).status).toBe('ok')
  })

  test('a chosen cloud engine needs its account or provider', async () => {
    const chatbox = deps({ voiceInputModel: { provider: 'chatbox-ai', model: 'chatbox-asr-1' } })
    expect((await runSlotTest('asr', chatbox)).status).toBe('fail')
    expect((await runSlotTest('asr', { ...chatbox, hasLicense: true })).status).toBe('ok')
    const fish = deps({ voiceInputModel: { provider: 'fish-audio', model: 'fish-audio/transcribe-1' } })
    expect((await runSlotTest('asr', fish)).status).toBe('ok')
    const groq = deps({ voiceInputModel: { provider: 'groq', model: 'whisper-large-v3-turbo' } })
    expect((await runSlotTest('asr', groq)).status).toBe('fail')
  })
})
