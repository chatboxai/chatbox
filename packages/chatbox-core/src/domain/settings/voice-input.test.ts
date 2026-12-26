import { NetworkError } from '@shared/models/errors'
import { createAfetch } from '@shared/request/request'
import { describe, expect, it } from 'vitest'
import {
  appendTranscript,
  CHATBOX_VOICE_INPUT,
  cloudLanguageHint,
  describeSpeechDownloadError,
  describeSystemSpeechUnsupported,
  describeVoiceInputError,
  effectiveVoiceInputSelection,
  findSpeechLocale,
  getSystemSpeechUnsupportedReason,
  isVoiceInputOffered,
  resolveVoiceInputEngine,
  resolveVoiceInputLanguage,
  SYSTEM_VOICE_INPUT,
  type SystemSpeechStatus,
  speechLanguageName,
  systemSpeechStatusFromLocales,
  TranscriptionUnsupportedError,
  UNSUPPORTED_SYSTEM_SPEECH,
} from './voice-input'

describe('resolveVoiceInputEngine', () => {
  it('uses on-device recognition automatically when it is available', () => {
    expect(resolveVoiceInputEngine(undefined, true)).toEqual({ kind: 'system' })
  })

  it('asks the user instead of falling back to a cloud service', () => {
    expect(resolveVoiceInputEngine(undefined, false)).toBeNull()
  })

  it('keeps a chosen engine even when on-device recognition is available or not', () => {
    expect(resolveVoiceInputEngine(SYSTEM_VOICE_INPUT, false)).toEqual({ kind: 'system' })
    expect(resolveVoiceInputEngine(CHATBOX_VOICE_INPUT, true)).toEqual({
      kind: 'cloud',
      provider: 'chatbox-ai',
      model: 'chatbox-asr-1',
    })
    expect(resolveVoiceInputEngine({ provider: 'fish-audio', model: 'fish-audio/transcribe-1' }, true)).toEqual({
      kind: 'cloud',
      provider: 'fish-audio',
      model: 'fish-audio/transcribe-1',
    })
  })
})

describe('appendTranscript', () => {
  it('fills an empty draft', () => {
    expect(appendTranscript('', ' hello ')).toBe('hello')
  })

  it('separates the transcript from existing text', () => {
    expect(appendTranscript('Draft', 'more')).toBe('Draft more')
    expect(appendTranscript('Draft\n', 'more')).toBe('Draft\nmore')
  })

  it('puts the transcript in place of the text an earlier attempt put into the draft', () => {
    expect(appendTranscript('Draft 第一段。 typed', '第一段。第二段。', '第一段。')).toBe(
      'Draft 第一段。第二段。 typed'
    )
    expect(appendTranscript('Draft edited', 'First. Second.', 'First.')).toBe('Draft edited First. Second.')
  })

  it('appends when the earlier text appears more than once, so text typed later stays as it is', () => {
    expect(appendTranscript('hello say hello', 'hello world', 'hello')).toBe('hello say hello hello world')
  })

  it('appends when the user edited the earlier text and the draft has no copy of it', () => {
    expect(appendTranscript('Hi there, typed', 'hello world', 'hello')).toBe('Hi there, typed hello world')
  })

  it('leaves the draft alone when nothing was recognized', () => {
    expect(appendTranscript('Draft', '  ')).toBe('Draft')
  })
})

describe('cloudLanguageHint', () => {
  it('reduces a locale to its language code', () => {
    expect(cloudLanguageHint('zh-CN')).toBe('zh')
    expect(cloudLanguageHint(undefined)).toBeUndefined()
  })
})

describe('describeVoiceInputError', () => {
  const platformInfo = { type: 'desktop', platform: 'darwin', os: 'darwin', version: 'test' }
  const zh: Record<string, string> = {
    'Chatbox AI online transcription requires the Lite plan or higher. You can also choose another speech recognition service.':
      'Chatbox AI 在线转写需要 Lite 或更高套餐。你也可以更换语音识别服务。',
    'Your Chatbox AI license is missing, invalid or expired. Check your license in Settings, or choose another speech recognition service.':
      'Chatbox AI 许可证缺失、无效或已过期。请在设置中检查许可证，或更换语音识别服务。',
    'You have used up your monthly Chatbox AI quota. Please <OpenSettingButton>go to Settings</OpenSettingButton> to view your quota usage or upgrade your plan.':
      '您已用完本月 Chatbox AI 额度，请<OpenSettingButton>前往设置</OpenSettingButton>查看用量或升级套餐。',
    'The selected model does not support speech transcription. Choose another model in Default Models.':
      '所选模型不支持语音转写，请在默认模型中选择其他模型。',
    'Network error. Check your connection and try again.': '网络错误，请检查网络连接后重试。',
  }
  const t = (key: string) => zh[key] ?? key

  async function chatboxError(status: number, body: object) {
    const afetch = createAfetch(platformInfo, async () => new Response(JSON.stringify(body), { status }))
    return afetch(
      'https://api.chatboxai.app/gateway/openai/v1/audio/transcriptions',
      { method: 'POST' },
      {
        parseChatboxRemoteError: true,
      }
    ).catch((error: unknown) => error)
  }

  it('localizes the free-tier restriction and keeps the service text as detail', async () => {
    const error = await chatboxError(450, {
      error: {
        code: 'free_tier_feature_restricted',
        detail: 'This feature is not available on the free plan. Please upgrade your license to access this feature.',
        request_id: 'request-1',
        status: 450,
        title: 'Feature Not Available',
      },
    })
    expect(describeVoiceInputError(error, t, 'chatbox-ai')).toEqual({
      message: 'Chatbox AI 在线转写需要 Lite 或更高套餐。你也可以更换语音识别服务。',
      detail: 'This feature is not available on the free plan. Please upgrade your license to access this feature.',
      chatboxPlan: true,
    })
  })

  it('tells a license problem apart from the plan restriction', async () => {
    const error = await chatboxError(401, { error: { message: 'Unauthorized' } })
    expect(describeVoiceInputError(error, t, 'chatbox-ai')).toEqual({
      message: 'Chatbox AI 许可证缺失、无效或已过期。请在设置中检查许可证，或更换语音识别服务。',
      detail: 'Unauthorized',
      chatboxPlan: true,
    })
  })

  it('shows the localized text of coded Chatbox AI errors without their link markup', async () => {
    const error = await chatboxError(499, {
      error: { code: 'token_quota_exhausted', message: 'You have used up your monthly quota.' },
    })
    expect(describeVoiceInputError(error, t, 'chatbox-ai')).toEqual({
      message: '您已用完本月 Chatbox AI 额度，请前往设置查看用量或升级套餐。',
      detail: 'You have used up your monthly quota.',
      chatboxPlan: true,
    })
  })

  it('picks the first readable service field as detail', async () => {
    const blankMessage = await chatboxError(450, {
      error: { code: 'free_tier_feature_restricted', message: '  ', detail: 'Upgrade to use voice input.' },
    })
    expect(describeVoiceInputError(blankMessage, t, 'chatbox-ai').detail).toBe('Upgrade to use voice input.')

    const unusableDetail = await chatboxError(450, {
      error: { code: 'free_tier_feature_restricted', detail: { reason: 'plan' } },
      message: 'Voice input needs a paid plan.',
    })
    expect(describeVoiceInputError(unusableDetail, t, 'chatbox-ai').detail).toBe('Voice input needs a paid plan.')
  })

  it('localizes a model without transcription and network failures', () => {
    expect(describeVoiceInputError(new TranscriptionUnsupportedError('GPT'), t, 'openai')).toEqual({
      message: '所选模型不支持语音转写，请在默认模型中选择其他模型。',
      detail: 'GPT does not support speech recognition',
      chatboxPlan: false,
    })
    expect(describeVoiceInputError(new NetworkError('fetch failed', 'api.openai.com'), t).message).toBe(
      '网络错误，请检查网络连接后重试。'
    )
  })

  it('keeps provider errors retryable', async () => {
    const error = await chatboxError(403, { error: { message: 'Invalid API key' } })
    expect(describeVoiceInputError(error, t, 'fish-audio')).toEqual({
      message: 'Invalid API key',
      detail: 'Invalid API key',
      chatboxPlan: false,
    })
    expect(describeVoiceInputError(new Error('offline'), t)).toMatchObject({ message: 'offline', chatboxPlan: false })
  })
})

describe('describeSpeechDownloadError', () => {
  const DOWNLOAD_FAILED =
    'Failed to download speech recognition for {{language}}. Check your network connection and try again.'
  const t = (key: string, options?: Record<string, string>) =>
    key === DOWNLOAD_FAILED ? `${options?.language}语音识别资源下载失败，请检查网络连接后重试。` : key

  it('names the language in the interface language', () => {
    const message = describeSpeechDownloadError('ko-KR', 'zh-Hans', t)
    expect(message).toBe('韩语语音识别资源下载失败，请检查网络连接后重试。')
    expect(speechLanguageName('ko-KR', 'en')).toBe('Korean')
  })

  it('keeps the script-specific name for Chinese', () => {
    expect(speechLanguageName('zh-TW', 'en')).toBe('繁體中文')
  })
})

describe('resolveVoiceInputLanguage', () => {
  it.each([
    ['zh-Hans', 'zh-CN'],
    ['zh-Hant', 'zh-TW'],
    ['en', 'en-US'],
    ['ja', 'ja-JP'],
    ['pt-PT', 'pt-PT'],
    ['nb-NO', 'nb-NO'],
  ])('uses the Chatbox language %s as %s when unset', (ui, locale) => {
    expect(resolveVoiceInputLanguage(undefined, ui)).toBe(locale)
  })

  it('preserves an explicit choice when the interface language changes', () => {
    expect(resolveVoiceInputLanguage('en-US', 'zh-Hans')).toBe('en-US')
    expect(resolveVoiceInputLanguage('en-US', 'ja')).toBe('en-US')
  })

  it('resolves the current interface language each time automatic recognition runs', () => {
    expect(resolveVoiceInputLanguage(undefined, 'zh-Hans')).toBe('zh-CN')
    expect(resolveVoiceInputLanguage(undefined, 'en')).toBe('en-US')
    expect(resolveVoiceInputLanguage(undefined, 'id')).toBe('id-ID')
  })
})

describe('findSpeechLocale', () => {
  it.each([
    ['zh-CN', ['en-US', 'cmn-Hans-CN'], 'cmn-Hans-CN'],
    ['zh-CN', ['zh_CN'], 'zh_CN'],
    ['zh-TW', ['cmn-Hans-CN', 'cmn-Hant-TW'], 'cmn-Hant-TW'],
    ['en-US', ['en-GB', 'en'], 'en'],
    ['ja-JP', ['ja-JP'], 'ja-JP'],
  ])('matches %s in %j', (locale, candidates, expected) => {
    expect(findSpeechLocale(locale, candidates)).toBe(expected)
  })

  it('does not match another region of the language', () => {
    expect(findSpeechLocale('en-US', ['en-GB', 'en-IN'])).toBeUndefined()
    expect(findSpeechLocale('zh-CN', ['cmn-Hant-TW'])).toBeUndefined()
  })
})

describe('systemSpeechStatusFromLocales', () => {
  const engine = 'android-speech-recognizer' as const

  it('separates a missing service, an unsupported language and a language that still has to be downloaded', () => {
    expect(
      systemSpeechStatusFromLocales('zh-CN', { engine, available: false, locales: [], installedLocales: [] })
    ).toMatchObject({ available: false, localeSupported: false, assetsInstalled: false })
    expect(
      systemSpeechStatusFromLocales('zh-CN', {
        engine,
        available: true,
        locales: ['en-US'],
        installedLocales: ['en-US'],
      })
    ).toMatchObject({ available: true, localeSupported: false, assetsInstalled: false })
    expect(
      systemSpeechStatusFromLocales('zh-CN', {
        engine,
        available: true,
        locales: ['en-US', 'zh-CN'],
        installedLocales: ['en-US'],
      })
    ).toMatchObject({ available: true, locale: 'zh-CN', localeSupported: true, assetsInstalled: false })
    expect(
      systemSpeechStatusFromLocales('zh-CN', { engine, available: true, locales: [], installedLocales: ['zh-CN'] })
    ).toMatchObject({ localeSupported: true, assetsInstalled: true })
  })

  it('names the language with the tag the recognizer reported, for downloads and recognition', () => {
    const report = { engine, available: true, locales: ['cmn-Hans-CN', 'en-US'], installedLocales: ['en-US'] }
    expect(systemSpeechStatusFromLocales('zh-CN', report)).toMatchObject({
      locale: 'zh-CN',
      serviceLocale: 'cmn-Hans-CN',
      localeSupported: true,
      assetsInstalled: false,
    })
    expect(systemSpeechStatusFromLocales('en-US', report).serviceLocale).toBe('en-US')
    expect(
      systemSpeechStatusFromLocales('zh-CN', { engine, available: true, locales: [], installedLocales: [] })
        .serviceLocale
    ).toBeUndefined()
  })

  it('checks the requested language rather than the device default', () => {
    const report = { engine, available: true, locales: ['en-US', 'zh-CN'], installedLocales: ['en-US'] }
    expect(systemSpeechStatusFromLocales('en-US', report).assetsInstalled).toBe(true)
    expect(systemSpeechStatusFromLocales('zh-CN', report).assetsInstalled).toBe(false)
  })

  it('leaves the language to the recognizer when the service reports no languages', () => {
    expect(
      systemSpeechStatusFromLocales('zh-CN', { engine, available: true, locales: [], installedLocales: [] })
    ).toEqual(expect.objectContaining({ localeSupported: true, assetsInstalled: true, assetsUnverified: true }))
  })

  it('marks reported installations as confirmed', () => {
    expect(
      systemSpeechStatusFromLocales('zh-CN', { engine, available: true, locales: [], installedLocales: ['zh-CN'] })
        .assetsUnverified
    ).toBeUndefined()
  })
})

describe('getSystemSpeechUnsupportedReason', () => {
  const ready: SystemSpeechStatus = {
    engine: 'speech-transcriber',
    available: true,
    locale: 'zh-CN',
    localeSupported: true,
    assetsInstalled: true,
  }
  const noLocales = { locales: [], installedLocales: [] }

  it('has no reason when recognition can be used, even before its download', () => {
    expect(getSystemSpeechUnsupportedReason(ready)).toBeUndefined()
    expect(getSystemSpeechUnsupportedReason({ ...ready, engine: 'qwen3-asr', assetsInstalled: false })).toBeUndefined()
  })

  it('names the platform when there is no recognizer at all', () => {
    expect(getSystemSpeechUnsupportedReason(UNSUPPORTED_SYSTEM_SPEECH)).toBe('platform')
  })

  it('keeps the reason the desktop main process reports', () => {
    expect(
      getSystemSpeechUnsupportedReason({ ...UNSUPPORTED_SYSTEM_SPEECH, unsupportedReason: 'helper-missing' })
    ).toBe('helper-missing')
    expect(
      getSystemSpeechUnsupportedReason({
        ...UNSUPPORTED_SYSTEM_SPEECH,
        engine: 'qwen3-asr',
        unsupportedReason: 'helper-missing',
      })
    ).toBe('helper-missing')
    expect(getSystemSpeechUnsupportedReason({ ...UNSUPPORTED_SYSTEM_SPEECH, unsupportedReason: 'check-failed' })).toBe(
      'check-failed'
    )
  })

  it('reports an unsupported language when the recognizer is available', () => {
    expect(getSystemSpeechUnsupportedReason({ ...ready, localeSupported: false })).toBe('language')
    expect(
      getSystemSpeechUnsupportedReason(
        systemSpeechStatusFromLocales('ar-SA', {
          engine: 'sf-speech-recognizer',
          available: true,
          locales: ['en-US'],
          installedLocales: [],
        })
      )
    ).toBe('language')
  })

  it('points Android devices without on-device recognition to its requirements', () => {
    const status = systemSpeechStatusFromLocales('en-US', {
      engine: 'android-speech-recognizer',
      available: false,
      ...noLocales,
    })
    expect(getSystemSpeechUnsupportedReason(status)).toBe('android-on-device')
  })

  it('distinguishes a macOS recognizer that is turned off from a language neither engine handles', () => {
    expect(
      getSystemSpeechUnsupportedReason({
        engine: 'sf-speech-recognizer',
        available: false,
        localeSupported: true,
        assetsInstalled: true,
      })
    ).toBe('service-unavailable')
    expect(
      getSystemSpeechUnsupportedReason({
        engine: null,
        available: false,
        localeSupported: false,
        assetsInstalled: false,
      })
    ).toBe('language')
  })

  it('describes every reason with its next step', () => {
    const t = (key: string) => key
    expect(describeSystemSpeechUnsupported('platform', t)).toContain('Default Models')
    expect(describeSystemSpeechUnsupported('helper-missing', t)).toContain('Reinstall Chatbox')
    expect(describeSystemSpeechUnsupported('check-failed', t)).toContain('Try again later')
    expect(describeSystemSpeechUnsupported('android-on-device', t)).toContain('Android 13')
    expect(describeSystemSpeechUnsupported('service-unavailable', t)).toContain('Dictation')
    expect(describeSystemSpeechUnsupported('language', t)).toContain('Choose another one')
  })
})

describe('effectiveVoiceInputSelection', () => {
  it('treats a saved Chatbox AI choice as Auto without a paid plan', () => {
    const openai = { provider: 'openai', model: 'whisper-1' }
    expect(effectiveVoiceInputSelection(CHATBOX_VOICE_INPUT, false)).toBeUndefined()
    expect(effectiveVoiceInputSelection(CHATBOX_VOICE_INPUT, true)).toEqual(CHATBOX_VOICE_INPUT)
    expect(effectiveVoiceInputSelection(SYSTEM_VOICE_INPUT, false)).toEqual(SYSTEM_VOICE_INPUT)
    expect(effectiveVoiceInputSelection(openai, false)).toEqual(openai)
    expect(effectiveVoiceInputSelection(undefined, true)).toBeUndefined()
  })
})

describe('isVoiceInputOffered', () => {
  const OPENAI = { provider: 'openai', model: 'whisper-1' }

  it('is offered wherever on-device recognition is available', () => {
    expect(isVoiceInputOffered({ systemAvailable: true, chatboxAIPaid: false, selection: undefined })).toBe(true)
    expect(isVoiceInputOffered({ systemAvailable: true, chatboxAIPaid: false, selection: CHATBOX_VOICE_INPUT })).toBe(
      true
    )
  })

  it('is offered for cloud transcription to paid Chatbox AI users without on-device recognition', () => {
    for (const selection of [undefined, SYSTEM_VOICE_INPUT, CHATBOX_VOICE_INPUT]) {
      expect(isVoiceInputOffered({ systemAvailable: false, chatboxAIPaid: true, selection })).toBe(true)
      expect(isVoiceInputOffered({ systemAvailable: undefined, chatboxAIPaid: true, selection })).toBe(true)
    }
  })

  it('is hidden from free users without on-device recognition, including Android below 13', () => {
    for (const selection of [undefined, SYSTEM_VOICE_INPUT, CHATBOX_VOICE_INPUT]) {
      expect(isVoiceInputOffered({ systemAvailable: false, chatboxAIPaid: false, selection })).toBe(false)
      expect(isVoiceInputOffered({ systemAvailable: undefined, chatboxAIPaid: false, selection })).toBe(false)
    }
  })

  it('is offered to free users who chose a transcription model of their own provider', () => {
    expect(isVoiceInputOffered({ systemAvailable: false, chatboxAIPaid: false, selection: OPENAI })).toBe(true)
  })
})
