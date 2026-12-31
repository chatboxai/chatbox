import { shell } from 'electron'
import log from 'electron-log/main'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { isAllowedExternalUrl, openExternalUrl } from './external-link'

vi.mock('electron', () => ({ shell: { openExternal: vi.fn() } }))
vi.mock('electron-log/main', () => ({ default: { warn: vi.fn() } }))

const microphone = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'
const speech = 'x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition'

describe('openExternalUrl', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it.each([
    'http://127.0.0.1:8080/sandbox/preview.html',
    'https://example.com/path?q=a%20b#section',
    'mailto:hi@chatboxai.com?subject=Support',
    'HTTP://example.com',
    'HtTpS://example.com',
    'MaIlTo:hi@chatboxai.com',
    microphone,
    speech,
  ])('opens %s unchanged', async (url) => {
    expect(isAllowedExternalUrl(url)).toBe(true)
    await openExternalUrl(url)
    expect(shell.openExternal).toHaveBeenCalledExactlyOnceWith(url)
    expect(log.warn).not.toHaveBeenCalled()
  })

  it.each([
    'file:///tmp/document',
    'JaVaScRiPt:alert(1)',
    'data:text/plain,hello',
    'smb://server/share',
    'ms-msdt:/id',
    'search-ms:query=example',
    'ms-settings:privacy-microphone',
    'itms-apps://itunes.apple.com/app/id6471368056',
    'ftp://example.com',
    'custom:https://example.com',
    'x-apple.systempreferences:com.apple.preference.security?Privacy_Camera',
    'x-apple.systempreferences:com.apple.preference.general',
    'X-APPLE.SYSTEMPREFERENCES:com.apple.preference.security?Privacy_Microphone',
    `${microphone}&extra=1`,
    `${speech}#fragment`,
    `${speech} `,
    '',
    '   ',
    ' https://example.com',
    'not a URL',
    '//example.com',
    '/relative',
    'https://',
    'https://bad host',
    'http://example.com:invalid',
    'https://example.com/\0path',
    'ht\ttps://example.com',
    'https://example.com/\npath',
    'mailto:hi@chatboxai.com\r',
    'https://example.com/\u007f',
    'https://example.com/\u0085path',
    null,
    undefined,
    false,
    42,
    new URL('https://example.com'),
    { toString: () => 'https://example.com' },
  ])('warns and skips %j without throwing', async (url) => {
    expect(isAllowedExternalUrl(url)).toBe(false)
    await expect(openExternalUrl(url)).resolves.toBeUndefined()
    expect(shell.openExternal).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalledOnce()
  })

  it('propagates shell errors to callers for allowed links', async () => {
    vi.mocked(shell.openExternal).mockRejectedValueOnce(new Error('No browser available'))
    await expect(openExternalUrl('https://example.com')).rejects.toThrow('No browser available')
  })
})
