import { CapacitorHttp, type HttpResponse } from '@capacitor/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AteveSearch } from './ateve'
import { webSearchExecutor } from './index'

vi.mock('@capacitor/core', () => ({ CapacitorHttp: { request: vi.fn() } }))
vi.mock('@/platform', () => ({ default: { type: 'mobile' } }))
vi.mock('@/packages/remote', () => ({ getChatboxWebSearchRequestOptions: vi.fn() }))
vi.mock('@/stores/settingsStore', () => ({ settingsStore: { getState: vi.fn() } }))
vi.mock('@/stores/settingActions', () => ({
  getExtensionSettings: () => ({ webSearch: { provider: 'ateve', ateveApiKey: ' fixture ' } }),
  getLanguage: () => 'en',
  getLicenseKey: () => '',
}))

const request = vi.mocked(CapacitorHttp.request)
function response(status: number, data: unknown): HttpResponse {
  return { status, data, headers: {}, url: 'https://api.ateve.ai/v1/search' }
}

describe('Ateve mobile search', () => {
  beforeEach(() => {
    request.mockReset()
  })

  it('skips the native request when already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(new AteveSearch('fixture').search('q', controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    })
    expect(request).not.toHaveBeenCalled()
  })

  it('rejects on abort without caching a late native result', async () => {
    const controller = new AbortController()
    let finish!: (value: HttpResponse) => void
    request.mockImplementationOnce(
      () =>
        new Promise<HttpResponse>((resolve) => {
          finish = resolve
          controller.abort()
        })
    )
    const args = { query: 'cancelled mobile search' }
    await expect(webSearchExecutor(args, { abortSignal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    })
    finish(response(200, { results: [{ url: 'https://example.org/stale' }] }))

    request.mockResolvedValueOnce(response(200, { results: [{ url: 'https://example.org/fresh' }] }))
    const result = await webSearchExecutor(args, {})
    expect(request).toHaveBeenCalledTimes(2)
    expect(result.searchResults[0].link).toBe('https://example.org/fresh')
    expect(request.mock.calls[1][0].headers).toMatchObject({
      authorization: 'Bearer fixture',
      'user-agent': 'ateve-chatbox/0.1.0',
    })
  })

  it.each([401, 429, 503])('preserves HTTP %i instead of parsing the error as search results', async (status) => {
    request.mockResolvedValueOnce(response(status, { error: 'request failed' }))
    await expect(new AteveSearch('fixture').search('q')).rejects.toThrow(`Ateve search failed with status ${status}`)
    expect(request).toHaveBeenCalledTimes(1)
  })
})
