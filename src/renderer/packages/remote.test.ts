import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildChatboxAIGroupViews } from '@/components/ModelSelectorV2/chatboxCatalog'
import {
  getChatboxAIModelList,
  getModelManifest,
  getUserProfile,
  getWebAuthToken,
  listLicensesByUser,
  loginOrSignupWithEmailCode,
  recordMessageFeedback,
  refreshAccessToken,
  sendEmailLoginCode,
  uploadAndCreateUserFile,
  uploadAndParseUserFile,
} from './remote'

const { afetch, authenticatedAfetch, authTokens, upload, setBlob } = vi.hoisted(() => {
  const afetch = vi.fn()
  return {
    afetch,
    authenticatedAfetch: vi.fn((...args: unknown[]) => afetch(...args)),
    authTokens: { current: null as { accessToken: string; refreshToken: string } | null },
    upload: vi.fn(),
    setBlob: vi.fn(),
  }
})

vi.mock('@shared/request/request', () => ({
  createAfetch: () => afetch,
  createAuthenticatedAfetch: () => authenticatedAfetch,
  uploadFile: upload,
}))
vi.mock('@shared/request/chatboxai_pool', () => ({ getChatboxAPIOrigin: () => 'https://example.test' }))
vi.mock('@/lib/utils', () => ({ getLogger: () => ({ error: vi.fn() }) }))
vi.mock('@/platform', () => ({
  default: {
    type: 'web',
    getPlatform: async () => 'web',
    getVersion: async () => 'test',
    getDeviceName: async () => 'test',
    setStoreBlob: setBlob,
  },
}))
vi.mock('@/stores/authInfoStore', () => ({
  authInfoStore: { getState: () => ({ getTokens: () => authTokens.current }) },
}))
vi.mock('@/variables', () => ({ CHATBOX_BUILD_CHANNEL: 'test', USE_BETA_CHATBOX: false, USE_LOCAL_CHATBOX: false }))
vi.mock('./navigator', () => ({ getOS: () => 'Unknown' }))

const supportedModels = [
  { modelId: 'chat', modelName: 'Chat', apiStyle: 'openai' },
  { modelId: 'responses', modelName: 'Responses', apiStyle: 'openai-responses' },
  { modelId: 'legacy', modelName: 'Legacy' },
]
const incompatibleModels = [
  { modelId: 'future', modelName: 'Future', apiStyle: 'future-api' },
  { modelId: 'future-capability', modelName: 'Future capability', capabilities: ['future-capability'] },
  { modelId: 'malformed' },
  null,
]
const image = {
  modelId: 'image',
  modelName: 'Image',
  type: 'image',
  apiStyle: 'openai',
  description: 'Create detailed images from text and reference images.',
}

function respond(data: unknown) {
  afetch.mockResolvedValue({ ok: true, headers: new Headers(), json: async () => ({ success: true, data }) })
}

describe('remote model catalog compatibility', () => {
  beforeEach(() => afetch.mockReset())

  it('keeps supported manifest models and images when other entries are incompatible', async () => {
    respond({
      groupName: 'Chatbox AI',
      models: [...supportedModels, ...incompatibleModels],
      imageModels: [...incompatibleModels, image],
    })

    const result = await getModelManifest({ aiProvider: 'chatbox-ai' })

    expect(result.models).toEqual(supportedModels)
    expect(result.imageModels).toEqual([image])
  })

  it('keeps model-list metadata and skips filtered IDs in the rendered groups', async () => {
    const models = Object.fromEntries(supportedModels.map((model) => [model.modelId, model]))
    const rejected = Object.fromEntries(incompatibleModels.map((model, index) => [`invalid-${index}`, model]))
    respond({
      provider: { id: 'chatbox-ai', name: 'Chatbox AI' },
      groups: [{ id: 'basic', modelIds: [...Object.keys(rejected), ...Object.keys(models)] }],
      models: {
        ...rejected,
        ...models,
        priced: { ...supportedModels[0], modelId: 'priced', access: { available: false }, costLevel: 'high' },
        'bad-price': { ...supportedModels[0], modelId: 'bad-price', pricing: { tieredPricing: 'invalid' } },
      },
      imageModels: [...incompatibleModels, image],
    })

    const result = await getChatboxAIModelList({})

    expect(Object.keys(result.models)).toEqual(['chat', 'responses', 'legacy', 'priced'])
    expect(result.models.responses.apiStyle).toBe('openai-responses')
    expect(result.models.priced).toMatchObject({ access: { available: false }, costLevel: 'high' })
    expect(result.imageModels).toEqual([image])
    expect(
      buildChatboxAIGroupViews({ catalog: result, search: '', expandedAdvanced: false, collapsedGroupIds: new Set() })
    ).toEqual([expect.objectContaining({ modelIds: ['chat', 'responses', 'legacy'], total: 3 })])
  })

  it('returns empty collections when every model is incompatible', async () => {
    respond({ groupName: 'Chatbox AI', models: incompatibleModels })
    expect(await getModelManifest({ aiProvider: 'chatbox-ai' })).toMatchObject({ models: [], imageModels: [] })

    respond({
      provider: { id: 'chatbox-ai', name: 'Chatbox AI' },
      groups: [],
      models: { future: incompatibleModels[0] },
    })
    expect(await getChatboxAIModelList({})).toMatchObject({ models: {}, imageModels: [] })
  })

  it('rejects malformed response envelopes and collection shapes', async () => {
    respond({ groupName: 'Chatbox AI', models: {} })
    await expect(getModelManifest({ aiProvider: 'chatbox-ai' })).rejects.toThrow()

    respond({ provider: { id: 'chatbox-ai', name: 'Chatbox AI' }, groups: [], models: [] })
    await expect(getChatboxAIModelList({})).rejects.toThrow()

    respond({ models: {} })
    await expect(getChatboxAIModelList({})).rejects.toThrow()
  })
})

describe('account API origin', () => {
  beforeEach(() => {
    afetch.mockReset().mockResolvedValue({
      ok: true,
      json: async () => ({ data: { access_token: 'access', refresh_token: 'refresh' } }),
      headers: { get: () => 'token' },
    })
  })

  it('passes the email-code abort signal to the request', async () => {
    const signal = new AbortController().signal
    await sendEmailLoginCode({ email: 'user@example.test', signal })
    expect(afetch.mock.calls[0][1].signal).toBe(signal)
  })

  it.each([
    ['/api/auth/send_email_login_code', () => sendEmailLoginCode({ email: 'user@example.test' })],
    [
      '/api/auth/login_or_signup_with_email_code',
      () => loginOrSignupWithEmailCode({ email: 'user@example.test', code: '1' }),
    ],
    ['/api/auth/web_auth_token/generate', () => getWebAuthToken()],
    ['/api/auth/token_refresh', () => refreshAccessToken({ refreshToken: 'refresh' })],
    ['/api/user/profile', () => getUserProfile()],
    ['/api/license/list_by_user', () => listLicensesByUser()],
  ])('sends %s to the selected Chatbox API origin', async (path, call) => {
    await call()

    expect(afetch.mock.calls[0][0]).toBe(`https://example.test${path}`)
  })
})

describe('cloud file parsing transport', () => {
  beforeEach(() => {
    afetch.mockReset()
    upload.mockReset().mockResolvedValue({})
    setBlob.mockReset().mockResolvedValue(undefined)
    afetch
      .mockResolvedValueOnce({
        json: async () => ({ data: { url: 'https://upload.test/file', filename: 'report.doc' } }),
      })
      .mockResolvedValueOnce({ json: async () => ({ data: { uuid: 'fixture', content: 'Parsed text' } }) })
  })

  it('passes a signal without throwIfAborted through uploaded document parsing', async () => {
    const file = new File(['fixture'], 'report.doc', { type: 'application/msword' })
    const { signal } = new AbortController()
    Object.defineProperty(signal, 'throwIfAborted', { value: undefined })
    expect(await uploadAndParseUserFile('test-license', file, signal)).toBe('Parsed text')
    expect(afetch).toHaveBeenCalledTimes(2)
    expect(afetch.mock.calls.every((call) => call[1].signal === signal)).toBe(true)
    expect(upload).toHaveBeenCalledWith(file, 'https://upload.test/file', signal)
    expect(JSON.parse(afetch.mock.calls[1][1].body)).toMatchObject({
      returnContent: true,
      filetype: 'application/msword',
    })
    expect(setBlob).not.toHaveBeenCalled()
  })

  it('does not start parsing when canceled during the upload', async () => {
    const controller = new AbortController()
    Object.defineProperty(controller.signal, 'throwIfAborted', { value: undefined })
    upload.mockImplementationOnce(async () => controller.abort())
    await expect(
      uploadAndParseUserFile('test-license', new File(['fixture'], 'report.doc'), controller.signal)
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(afetch).toHaveBeenCalledTimes(1)
    expect(setBlob).not.toHaveBeenCalled()
  })

  it('preserves the ordinary attachment storage path', async () => {
    const key = await uploadAndCreateUserFile(
      'test-license',
      new File(['fixture'], 'report.doc', { type: 'application/msword' })
    )
    expect(key).toBe('parseFile-report.doc_fixture.msword.txt')
    expect(setBlob).toHaveBeenCalledWith(key, 'Parsed text')
  })
})

describe('refreshAccessToken', () => {
  beforeEach(() => afetch.mockReset())

  function refreshResponse(accessToken: string, refreshToken: string) {
    const headers = new Headers({ 'x-chatbox-access-token': accessToken, 'x-chatbox-refresh-token': refreshToken })
    return { ok: true, headers, json: async () => ({ data: { result: 'ok' } }) }
  }

  it('shares one in-flight refresh per refresh token', async () => {
    let resolve: (value: unknown) => void = () => undefined
    afetch.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done
      })
    )

    const first = refreshAccessToken({ refreshToken: 'refresh-a' })
    const second = refreshAccessToken({ refreshToken: 'refresh-a' })
    resolve(refreshResponse('access-b', 'refresh-b'))

    await expect(Promise.all([first, second])).resolves.toEqual([
      { accessToken: 'access-b', refreshToken: 'refresh-b' },
      { accessToken: 'access-b', refreshToken: 'refresh-b' },
    ])
    expect(afetch).toHaveBeenCalledTimes(1)
  })

  it('starts a new refresh once the previous one settled', async () => {
    afetch
      .mockResolvedValueOnce(refreshResponse('access-b', 'refresh-b'))
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(refreshResponse('access-c', 'refresh-c'))

    await refreshAccessToken({ refreshToken: 'refresh-a' })
    await expect(refreshAccessToken({ refreshToken: 'refresh-a' })).rejects.toThrow('network down')
    await expect(refreshAccessToken({ refreshToken: 'refresh-a' })).resolves.toEqual({
      accessToken: 'access-c',
      refreshToken: 'refresh-c',
    })
    expect(afetch).toHaveBeenCalledTimes(3)
  })
})

describe('account requests', () => {
  beforeEach(() => afetch.mockReset())

  it('keeps the transport error, so callers can classify Chatbox API failures', async () => {
    const transportError = new Error('invalid_code')
    afetch.mockRejectedValueOnce(transportError)

    await expect(loginOrSignupWithEmailCode({ email: 'user@example.test', code: '1' })).rejects.toBe(transportError)
    expect(afetch.mock.calls[0][2]).toEqual({ parseChatboxRemoteError: true, retry: 1 })
  })
})

describe('recordMessageFeedback', () => {
  const metadata = {
    message_id: 'm1',
    conversation_id: 's1',
    message_timestamp: 1700000000000,
    reasons: ['other' as const],
  }

  beforeEach(() => {
    afetch.mockReset().mockResolvedValue({ ok: true })
    authenticatedAfetch.mockClear()
    authTokens.current = null
  })

  it('sends nothing without a sign-in or license', async () => {
    await recordMessageFeedback({ event: 'like', metadata })
    expect(afetch).not.toHaveBeenCalled()
  })

  it('reports with the license alone, without the token-carrying client', async () => {
    await recordMessageFeedback({ event: 'dislike', licenseKey: 'lic', metadata })
    expect(authenticatedAfetch).not.toHaveBeenCalled()
    expect(afetch.mock.calls[0][0]).toBe('https://example.test/api/user/behavior_events/record')
    expect(JSON.parse(afetch.mock.calls[0][1].body)).toEqual({ event: 'dislike', license_key: 'lic', metadata })
  })

  it('reports through the signed-in client when the user is signed in', async () => {
    authTokens.current = { accessToken: 'a', refreshToken: 'r' }
    await recordMessageFeedback({ event: 'like', metadata })
    expect(authenticatedAfetch).toHaveBeenCalledTimes(1)
    expect(JSON.parse(afetch.mock.calls[0][1].body)).toEqual({ event: 'like', metadata })
  })

  it('includes error and request_id metadata when provided', async () => {
    authTokens.current = { accessToken: 'a', refreshToken: 'r' }
    const errorMetadata = {
      ...metadata,
      error: 'API Error: Status Code 500',
      request_id: 'req-123',
    }
    await recordMessageFeedback({ event: 'dislike', metadata: errorMetadata })
    expect(JSON.parse(afetch.mock.calls[0][1].body)).toEqual({ event: 'dislike', metadata: errorMetadata })
  })
})
