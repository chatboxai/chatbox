import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'

export function getChatboxWebsiteLocale(language: string): string {
  const aliases: Record<string, string> = { 'zh-Hans': 'zh', 'zh-Hant': 'zh-TW', ko: 'en', tr: 'en' }
  return aliases[language] || language || 'en'
}

export function getExpansionPackPath(licenseKey: string, language: string): string {
  const locale = getChatboxWebsiteLocale(language)
  return `/${locale}/user/overview?buyPack=${bytesToHex(sha256(licenseKey))}`
}
