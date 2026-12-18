import { jsonMembers, readJsonRange } from '../../backup-import/json-ranges'
import { isZip, LEGACY_JSON_BYTES, readV1, zipManifest } from '../../backup-import/readers'
import { isLegacyResourceKey } from '../../backup-import/string-resource'
import { defaultBackupCodec } from '../../backup-v3/codec'
import { BACKUP_V3_LIMITS, parseBackupComplete, parseBackupManifest, parseBackupRecord } from '../../backup-v3/schema'
import type { BackupCodec } from '../../backup-v3/types'
import { type ByteSource, readFileBytes } from '../../io'
import { isAbortError, throwIfAborted } from '../../utils/abort'
import { inspectDeepSeekArchive } from '../deepseek'
import { stripUtf8Bom } from './session-importer'
import type { DetectChatExportOptions, DetectedChatExport } from './types'

const NON_BACKUP_ZIP_EXTENSIONS = ['.docx', '.pptx', '.xlsx', '.odt', '.odp', '.ods', '.epub', '.numbers']
const FIRST_LINE_PEEK_BYTES = 512 * 1024
const HTML_PEEK_BYTES = 64 * 1024
const MAX_METADATA_JSON_BYTES = 128 * 1024
const MAX_DETECT_JSON_KEYS = 65_534
const VALID_MESSAGE_ROLES = new Set(['system', 'user', 'assistant', 'tool'])
const STRONG_V1_BACKUP_KEYS = new Set([
  'chat-sessions',
  'chat-sessions-list',
  'myCopilots',
  'chat-session-settings',
  'picture-session-settings',
  'session-folders',
  'agent-soul',
  'agent-memories',
  'copilot-memories',
  'copilot-memory-owners',
  'copilot-memory-state-tokens',
])
const CHATBOX_SESSION_HINT_KEYS = new Set([
  'threads',
  'messageForksHash',
  'compactionPoints',
  'copilotId',
  'assistantAvatarKey',
  'backgroundImage',
  'settings',
])
const CHATBOX_SETTINGS_HINT_KEYS = new Set([
  'providers',
  'aiProvider',
  'customProviders',
  'defaultChatModel',
  'showWordCount',
  'showTokenCount',
  'licenseKey',
])
const CHATBOX_MESSAGE_HINT_KEYS = new Set([
  'timestamp',
  'wordCount',
  'tokenCount',
  'generating',
  'aiProvider',
  'model',
  'files',
  'links',
  'reasoningContent',
])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function shouldSkipZipInspection(fileName?: string): boolean {
  if (!fileName) return false
  const lower = fileName.toLowerCase()
  return NON_BACKUP_ZIP_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

function decodeUtf8Lenient(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
}

function firstNonWhitespaceByte(bytes: Uint8Array): number | null {
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]
    if (byte === 32 || byte === 9 || byte === 10 || byte === 13) continue
    return byte
  }
  return null
}

function extractHtmlTitle(headText: string, fileName?: string): string {
  const h1Match = /<h1[^>]*>[\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/i.exec(headText)
  if (h1Match?.[1]) {
    const cleaned = decodeBasicHtmlEntities(h1Match[1].replace(/<[^>]*>/g, '').trim())
    if (cleaned) return cleaned
  }
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(headText)
  if (titleMatch?.[1]) {
    const cleaned = decodeBasicHtmlEntities(titleMatch[1].replace(/<[^>]*>/g, '').trim())
    if (cleaned) return cleaned
  }
  if (fileName) {
    return fileName.replace(/\.(html?|xhtml)$/i, '')
  }
  return ''
}

function decodeBasicHtmlEntities(value: string): string {
  return value
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&#x27;', "'")
}

async function detectZipExport(
  source: ByteSource,
  signal: AbortSignal | undefined,
  codec: BackupCodec | undefined
): Promise<DetectedChatExport | null> {
  let manifest: unknown
  try {
    manifest = await zipManifest(source, { signal, codec })
  } catch (error) {
    if (isAbortError(error) || signal?.aborted) throw error
    return null
  }
  if (!isPlainObject(manifest)) return null

  if (manifest.format === 'chatbox-backup') {
    if (manifest.formatVersion === 3) {
      try {
        const parsed = parseBackupManifest(manifest)
        return { kind: 'chatbox-backup', formatVersion: 3, selection: parsed.selection }
      } catch {
        return null
      }
    }
    if (manifest.formatVersion === 2) {
      const data = isPlainObject(manifest.data) ? manifest.data : {}
      const sessions = Array.isArray(manifest.sessions) ? manifest.sessions : []
      return {
        kind: 'chatbox-backup',
        formatVersion: 2,
        selection: {
          sessions: sessions.length > 0 || Boolean(data.sessionSettings),
          settings: Boolean(data.settings),
          copilots: Boolean(data.copilots),
          credentials: Boolean(data.settings),
        },
      }
    }
  }

  if (manifest.export_format_version === 3) {
    try {
      const conversationCount = await inspectDeepSeekArchive(source, signal, codec)
      return { kind: 'deepseek-archive', conversationCount }
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) throw error
      return null
    }
  }

  return null
}

async function detectJsonLinesExport(
  source: ByteSource,
  signal: AbortSignal | undefined,
  codec: BackupCodec
): Promise<DetectedChatExport | null> {
  const peekLength = Math.min(source.size, FIRST_LINE_PEEK_BYTES)
  const raw = stripUtf8Bom(await readFileBytes(source, 0, peekLength))
  throwIfAborted(signal)

  let lineStart = 0
  while (lineStart < raw.length) {
    const byte = raw[lineStart]
    if (byte === 32 || byte === 9 || byte === 10 || byte === 13) {
      lineStart++
      continue
    }
    break
  }
  if (lineStart >= raw.length) return null

  let lineEnd = raw.indexOf(10, lineStart)
  if (lineEnd < 0) {
    if (source.size > peekLength) return null
    lineEnd = raw.length
  }
  const lineSlice =
    lineEnd > lineStart && raw[lineEnd - 1] === 13
      ? raw.subarray(lineStart, lineEnd - 1)
      : raw.subarray(lineStart, lineEnd)
  if (lineSlice.length === 0) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(codec.decodeUtf8(lineSlice))
  } catch {
    return null
  }
  if (!isPlainObject(parsed) || typeof parsed.type !== 'string') return null

  if (parsed.type === 'session') {
    try {
      const record = parseBackupRecord(parsed)
      if (record.type === 'session') {
        return {
          kind: 'chatbox-session-jsonl',
          sessionId: record.session.id,
          sessionName: record.session.name || '',
        }
      }
    } catch {
      return null
    }
  }

  if (parsed.type === 'resource') {
    try {
      const record = parseBackupRecord(parsed)
      if (record.type === 'resource') {
        return { kind: 'chatbox-backup-metadata', metadataKind: 'resources', formatVersion: 3 }
      }
    } catch {
      return null
    }
  }

  if (parsed.type === 'warning') {
    try {
      const record = parseBackupRecord(parsed)
      if (record.type === 'warning') {
        return { kind: 'chatbox-backup-metadata', metadataKind: 'warnings', formatVersion: 3 }
      }
    } catch {
      return null
    }
  }

  return null
}

function isChatboxMessageShape(value: unknown, hasSessionContext: boolean): boolean {
  if (!isPlainObject(value)) return false
  if (typeof value.id !== 'string' || !value.id) return false
  if (typeof value.role !== 'string' || !VALID_MESSAGE_ROLES.has(value.role)) return false
  if (Array.isArray(value.contentParts)) return true
  if (typeof value.content === 'string') {
    if (hasSessionContext) return true
    for (const key of CHATBOX_MESSAGE_HINT_KEYS) {
      if (key in value) return true
    }
  }
  return false
}

async function detectJsonObjectExport(
  source: ByteSource,
  signal: AbortSignal | undefined,
  codec: BackupCodec
): Promise<DetectedChatExport | null> {
  if (source.size > BACKUP_V3_LIMITS.maxArchiveBytes) return null

  const members = new Map<string, { start: number; end: number }>()
  try {
    for await (const member of jsonMembers(source, 'object', undefined, signal, codec)) {
      if (members.size >= MAX_DETECT_JSON_KEYS) return null
      members.set(member.key, { start: member.start, end: member.end })
    }
  } catch (error) {
    if (isAbortError(error) || signal?.aborted) throw error
    return null
  }

  const formatRange = members.get('format')
  const formatVersionRange = members.get('formatVersion')
  if (formatRange && formatVersionRange && formatRange.end - formatRange.start <= 64) {
    try {
      const format = await readJsonRange(source, formatRange, 64, codec, signal)
      const version = await readJsonRange(source, formatVersionRange, 64, codec, signal)
      if (format === 'chatbox-backup' && (version === 2 || version === 3)) {
        return {
          kind: 'chatbox-backup-metadata',
          metadataKind: 'manifest',
          formatVersion: version,
        }
      }
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) throw error
    }
  }

  if (
    members.has('archiveId') &&
    members.has('counts') &&
    members.size <= 6 &&
    source.size <= MAX_METADATA_JSON_BYTES
  ) {
    try {
      const raw = JSON.parse(codec.decodeUtf8(stripUtf8Bom(await readFileBytes(source, 0, source.size))))
      parseBackupComplete(raw)
      return { kind: 'chatbox-backup-metadata', metadataKind: 'complete', formatVersion: 3 }
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) throw error
    }
  }

  let hasStrongV1Key = false
  for (const key of members.keys()) {
    if (key.startsWith('session:') || STRONG_V1_BACKUP_KEYS.has(key) || isLegacyResourceKey(key)) {
      hasStrongV1Key = true
      break
    }
  }
  if (!hasStrongV1Key && members.has('settings')) {
    if (members.has('configVersion')) {
      hasStrongV1Key = true
    } else {
      const settingsRange = members.get('settings')
      if (settingsRange && settingsRange.end - settingsRange.start <= 2 * 1024 * 1024) {
        try {
          const settingsValue = await readJsonRange(source, settingsRange, 2 * 1024 * 1024, codec, signal)
          if (isPlainObject(settingsValue)) {
            for (const hint of CHATBOX_SETTINGS_HINT_KEYS) {
              if (hint in settingsValue) {
                hasStrongV1Key = true
                break
              }
            }
          }
        } catch (error) {
          if (isAbortError(error) || signal?.aborted) throw error
        }
      }
    }
  }
  if (hasStrongV1Key) {
    try {
      const v1 = await readV1(source, { signal, codec }, true)
      return { kind: 'chatbox-backup', formatVersion: 1, selection: v1.selection }
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) throw error
    }
  }

  const idRange = members.get('id')
  const nameRange = members.get('name')
  const messagesRange = members.get('messages')
  if (idRange && nameRange && messagesRange && source.size <= LEGACY_JSON_BYTES) {
    try {
      const id = await readJsonRange(source, idRange, 8192, codec, signal)
      const name = await readJsonRange(source, nameRange, 64 * 1024, codec, signal)
      if (typeof id !== 'string' || !id || typeof name !== 'string') return null

      let hasSessionHint = false
      for (const key of CHATBOX_SESSION_HINT_KEYS) {
        if (members.has(key)) {
          hasSessionHint = true
          break
        }
      }
      const typeRange = members.get('type')
      if (!hasSessionHint && typeRange && typeRange.end - typeRange.start <= 32) {
        const sessionType = await readJsonRange(source, typeRange, 32, codec, signal)
        if (sessionType === 'chat' || sessionType === 'picture') {
          hasSessionHint = true
        }
      }

      let checked = 0
      let matchedMessage = false
      for await (const itemRange of jsonMembers(source, 'array', messagesRange, signal, codec)) {
        checked++
        const item = await readJsonRange(source, itemRange, 8 * 1024 * 1024, codec, signal)
        if (!isChatboxMessageShape(item, hasSessionHint)) return null
        matchedMessage = true
        if (checked >= 3) break
      }

      if (matchedMessage || (checked === 0 && hasSessionHint)) {
        return {
          kind: 'chatbox-session-json',
          sessionId: id,
          sessionName: name,
        }
      }
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) throw error
      return null
    }
  }

  return null
}

async function detectHtmlExport(
  source: ByteSource,
  fileName: string | undefined,
  signal: AbortSignal | undefined
): Promise<DetectedChatExport | null> {
  const headLen = Math.min(source.size, HTML_PEEK_BYTES)
  const headText = decodeUtf8Lenient(stripUtf8Bom(await readFileBytes(source, 0, headLen)))
  throwIfAborted(signal)

  let tailText = ''
  if (source.size > headLen) {
    const tailStart = Math.max(headLen, source.size - HTML_PEEK_BYTES)
    tailText = decodeUtf8Lenient(await readFileBytes(source, tailStart, source.size - tailStart))
    throwIfAborted(signal)
  }

  const combined = tailText ? `${headText}\n${tailText}` : headText
  const hasChatboxBrand =
    combined.includes('https://chatboxai.app/icon.png') || combined.includes('https://chatboxai.app')

  const hasInteractiveMarkers =
    combined.includes('id="chatbox-export-root"') && combined.includes('id="chatbox-export-data"')
  if (hasInteractiveMarkers) {
    return {
      kind: 'chatbox-html',
      variant: 'interactive',
      sessionName: extractHtmlTitle(headText, fileName),
    }
  }

  if (!hasChatboxBrand) return null

  const hasModernStaticMarkers =
    headText.includes('chatbox-export-message') || tailText.includes('chatbox-export-message')
  const hasLegacyStaticMarkers =
    headText.includes('<div class="prose-sm">') &&
    /<p class="text-(?:green|blue)-500 text-lg"><b>(?:SYSTEM|USER|ASSISTANT|TOOL):\s*<\/b><\/p>/i.test(headText)

  if (hasModernStaticMarkers || hasLegacyStaticMarkers) {
    return {
      kind: 'chatbox-html',
      variant: 'static',
      sessionName: extractHtmlTitle(headText, fileName),
    }
  }

  return null
}

export async function detectChatExportFile(
  source: ByteSource,
  options: DetectChatExportOptions = {}
): Promise<DetectedChatExport | null> {
  throwIfAborted(options.signal)
  if (source.size <= 0) return null

  const codec = options.codec ?? defaultBackupCodec

  if (!shouldSkipZipInspection(options.fileName) && (await isZip(source))) {
    return detectZipExport(source, options.signal, codec)
  }

  const probe = stripUtf8Bom(await readFileBytes(source, 0, Math.min(4096, source.size)))
  throwIfAborted(options.signal)
  const firstByte = firstNonWhitespaceByte(probe)
  if (firstByte === null) return null

  if (firstByte === 123) {
    const jsonl = await detectJsonLinesExport(source, options.signal, codec)
    if (jsonl) return jsonl
    return detectJsonObjectExport(source, options.signal, codec)
  }

  if (firstByte === 60) {
    return detectHtmlExport(source, options.fileName, options.signal)
  }

  return null
}
