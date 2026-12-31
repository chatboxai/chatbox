import { shell } from 'electron'
import log from 'electron-log/main'

const ALLOWED_SETTINGS_URLS = new Set([
  'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  'x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition',
])

export function isAllowedExternalUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== 'string' || rawUrl !== rawUrl.trim() || /\p{Control}/u.test(rawUrl)) {
    return false
  }

  if (ALLOWED_SETTINGS_URLS.has(rawUrl)) {
    return true
  }

  try {
    const { protocol } = new URL(rawUrl)
    return protocol === 'http:' || protocol === 'https:' || protocol === 'mailto:'
  } catch {
    return false
  }
}

export async function openExternalUrl(rawUrl: unknown): Promise<void> {
  if (!isAllowedExternalUrl(rawUrl)) {
    log.warn('Blocked invalid or disallowed external URL')
    return
  }
  await shell.openExternal(rawUrl)
}
