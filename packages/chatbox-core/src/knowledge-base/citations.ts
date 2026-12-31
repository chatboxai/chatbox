import type { Message, MessageToolCallPart } from '../types/session'

export interface KbCitationTarget {
  kbId?: number
  fileId: number
  chunkIndex: number
}

export interface KbCitationSnapshot {
  kbId?: number
  kbName?: string
  fileId: number
  filename: string
  chunkIndex: number
  text: string
  sectionPath?: string
  pageStart?: number
  pageEnd?: number
  matchSource?: 'hybrid' | 'semantic' | 'keyword'
  matchedSnippet?: string
  score?: number
  query?: string
}

export const EMPTY_KB_CITATIONS: ReadonlyMap<string, KbCitationSnapshot> = new Map()

const KB_CITATION_SCHEME_RE = /^\s*kb:/i
const KB_CITATION_HREF_RE = /^kb:(?:(\d+)\/)?(\d+)\/(\d+)$/i
const KB_CITATION_LINK_RE =
  /\[((?:\[[^\]\r\n]*\]|[^[\]\r\n])+)\]\(kb:(?:\d+\/)?\d+\/\d+(?:\s+(?:"[^"\r\n]*"|'[^'\r\n]*'))?\)/gi
const KB_CITATION_FAST_CHECK_RE = /\]\(kb:/i
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  return value as Record<string, unknown>
}

function parseMatchSource(value: unknown): 'hybrid' | 'semantic' | 'keyword' | undefined {
  if (value === 'hybrid' || value === 'semantic' || value === 'keyword') {
    return value
  }
  return undefined
}

export function isKbCitationHref(href?: string | null): boolean {
  return typeof href === 'string' && KB_CITATION_SCHEME_RE.test(href)
}

export function buildKbCitationHref(target: KbCitationTarget): string {
  if (isPositiveInt(target.kbId)) {
    return `kb:${target.kbId}/${target.fileId}/${target.chunkIndex}`
  }
  return `kb:${target.fileId}/${target.chunkIndex}`
}

export function buildKbCitationMarkdown(label: string, target: KbCitationTarget): string {
  const sanitizedLabel = label
    .replace(/[[\]\\`\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return `[${sanitizedLabel || `file-${target.fileId}`}](${buildKbCitationHref(target)})`
}

export function parseKbCitationHref(href?: string | null): KbCitationTarget | null {
  if (!href) return null
  const match = href.trim().match(KB_CITATION_HREF_RE)
  if (!match) return null
  const kbId = match[1] !== undefined ? Number(match[1]) : undefined
  const fileId = Number(match[2])
  const chunkIndex = Number(match[3])
  if (!isPositiveInt(fileId) || !isNonNegativeInt(chunkIndex)) {
    return null
  }
  if (kbId !== undefined && !isPositiveInt(kbId)) {
    return null
  }
  return kbId !== undefined ? { kbId, fileId, chunkIndex } : { fileId, chunkIndex }
}

export function getKbPageRange(pageStart?: number, pageEnd?: number): { start: number; end?: number } | undefined {
  if (!isPositiveInt(pageStart)) return undefined
  if (isPositiveInt(pageEnd) && pageEnd > pageStart) {
    return { start: pageStart, end: pageEnd }
  }
  return { start: pageStart }
}

function exactKey(kbId: number, fileId: number, chunkIndex: number): string {
  return `${kbId}:${fileId}:${chunkIndex}`
}

function fallbackKey(fileId: number, chunkIndex: number): string {
  return `*:${fileId}:${chunkIndex}`
}

function legacyKey(fileId: number, chunkIndex: number): string {
  return `legacy:${fileId}:${chunkIndex}`
}

function mergeSnapshots(existing: KbCitationSnapshot | undefined, incoming: KbCitationSnapshot): KbCitationSnapshot {
  if (!existing || existing.kbId !== incoming.kbId) {
    return incoming
  }
  const hasIncomingPages = isPositiveInt(incoming.pageStart)
  const pageStart = hasIncomingPages ? incoming.pageStart : existing.pageStart
  const pageEnd = hasIncomingPages ? incoming.pageEnd : existing.pageEnd
  const queryChanged = incoming.query !== undefined && incoming.query !== existing.query
  return {
    kbId: incoming.kbId ?? existing.kbId,
    kbName: incoming.kbName ?? existing.kbName,
    fileId: incoming.fileId,
    filename: incoming.filename || existing.filename,
    chunkIndex: incoming.chunkIndex,
    text: incoming.text.length >= existing.text.length ? incoming.text : existing.text,
    sectionPath: incoming.sectionPath ?? existing.sectionPath,
    pageStart,
    pageEnd,
    matchSource: incoming.matchSource ?? existing.matchSource,
    matchedSnippet: queryChanged ? incoming.matchedSnippet : (incoming.matchedSnippet ?? existing.matchedSnippet),
    score: incoming.score ?? existing.score,
    query: incoming.query ?? existing.query,
  }
}

export function lookupKbCitation(
  citations: ReadonlyMap<string, KbCitationSnapshot> | undefined,
  target: KbCitationTarget
): KbCitationSnapshot | undefined {
  if (!citations || citations.size === 0) return undefined
  if (isPositiveInt(target.kbId)) {
    const exact = citations.get(exactKey(target.kbId, target.fileId, target.chunkIndex))
    if (exact) return exact
    return citations.get(legacyKey(target.fileId, target.chunkIndex))
  }
  return (
    citations.get(fallbackKey(target.fileId, target.chunkIndex)) ??
    citations.get(legacyKey(target.fileId, target.chunkIndex))
  )
}

function replaceOutsideInlineCode(line: string): string {
  let result = ''
  let index = 0
  let plainStart = 0
  while (index < line.length) {
    if (line[index] !== '`') {
      index += 1
      continue
    }
    let tickCount = 1
    while (index + tickCount < line.length && line[index + tickCount] === '`') {
      tickCount += 1
    }
    const closingMarker = '`'.repeat(tickCount)
    let searchFrom = index + tickCount
    let closingIndex = -1
    while (searchFrom < line.length) {
      const candidate = line.indexOf(closingMarker, searchFrom)
      if (candidate === -1) break
      const prevIsTick = candidate > 0 && line[candidate - 1] === '`'
      const nextIsTick = candidate + tickCount < line.length && line[candidate + tickCount] === '`'
      if (!prevIsTick && !nextIsTick) {
        closingIndex = candidate
        break
      }
      searchFrom = candidate + 1
    }
    if (closingIndex === -1) {
      index += tickCount
      continue
    }
    result += replaceInlineKbLinksSegment(line.slice(plainStart, index))
    result += line.slice(index, closingIndex + tickCount)
    index = closingIndex + tickCount
    plainStart = index
  }
  if (plainStart < line.length) {
    result += replaceInlineKbLinksSegment(line.slice(plainStart))
  }
  return result
}

function replaceInlineKbLinksSegment(segment: string): string {
  if (!KB_CITATION_FAST_CHECK_RE.test(segment)) {
    return segment
  }
  return segment.replace(KB_CITATION_LINK_RE, (_match, rawLabel: string) => {
    const label = rawLabel.trim()
    if (!label) return ''
    if (label.startsWith('[') && label.endsWith(']')) {
      return label
    }
    return `[${label}]`
  })
}

export function stripKbCitationLinks(text: string): string {
  if (!text || !KB_CITATION_FAST_CHECK_RE.test(text)) {
    return text
  }
  const lines = text.split('\n')
  let activeFence: { char: string; length: number } | null = null
  const output: string[] = []
  for (const line of lines) {
    if (activeFence) {
      output.push(line)
      const closeRe = new RegExp(`^ {0,3}\\${activeFence.char}{${activeFence.length},}[\\t ]*$`)
      if (closeRe.test(line.replace(/\r$/, ''))) {
        activeFence = null
      }
      continue
    }
    const openMatch = line.match(FENCE_OPEN_RE)
    if (openMatch) {
      const marker = openMatch[1]
      const infoString = openMatch[2]
      if (marker[0] === '~' || !infoString.includes('`')) {
        activeFence = { char: marker[0], length: marker.length }
        output.push(line)
        continue
      }
    }
    output.push(replaceOutsideInlineCode(line))
  }
  return output.join('\n')
}

export function parseKbToolResult(result: unknown): Record<string, unknown> | unknown[] | null {
  if (typeof result === 'string') {
    const trimmed = result.trim()
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null
    try {
      const parsed = JSON.parse(trimmed)
      if (Array.isArray(parsed)) return parsed
      return asRecord(parsed)
    } catch {
      return null
    }
  }
  if (Array.isArray(result)) {
    return result
  }
  return asRecord(result)
}

function extractSearchResultsArray(items: unknown[], query?: string): KbCitationSnapshot[] {
  const snapshots: KbCitationSnapshot[] = []
  for (const rawItem of items) {
    const item = asRecord(rawItem)
    if (!item) continue
    const fileId = item.fileId
    const chunkIndex = item.chunkIndex
    const filename = typeof item.filename === 'string' ? item.filename : ''
    const text = typeof item.text === 'string' ? item.text : ''
    if (!isPositiveInt(fileId) || !isNonNegativeInt(chunkIndex) || !filename) {
      continue
    }
    const kbId = isPositiveInt(item.kbId) ? item.kbId : undefined
    const pageStart = isPositiveInt(item.pageStart) ? item.pageStart : undefined
    const pageEnd = isPositiveInt(item.pageEnd) ? item.pageEnd : undefined
    const matchSource = parseMatchSource(item.matchSource)
    snapshots.push({
      ...(kbId !== undefined ? { kbId } : {}),
      ...(typeof item.kbName === 'string' && item.kbName ? { kbName: item.kbName } : {}),
      fileId,
      filename,
      chunkIndex,
      text,
      ...(typeof item.sectionPath === 'string' && item.sectionPath ? { sectionPath: item.sectionPath } : {}),
      ...(pageStart !== undefined ? { pageStart } : {}),
      ...(pageStart !== undefined && pageEnd !== undefined ? { pageEnd } : {}),
      ...(matchSource ? { matchSource } : {}),
      ...(typeof item.matchedSnippet === 'string' && item.matchedSnippet
        ? { matchedSnippet: item.matchedSnippet }
        : {}),
      ...(typeof item.score === 'number' && Number.isFinite(item.score) ? { score: item.score } : {}),
      ...(query ? { query } : {}),
    })
  }
  return snapshots
}

export function extractKbCitationsFromToolCallPart(part: MessageToolCallPart): KbCitationSnapshot[] {
  if (part.state !== 'result') return []
  if (part.toolName !== 'knowledge_base' && part.toolName !== 'query_knowledge_base') {
    return []
  }
  const parsed = parseKbToolResult(part.result)
  if (!parsed) {
    return []
  }
  const args = asRecord(part.args)
  const argsQuery = typeof args?.query === 'string' && args.query.trim() ? args.query.trim() : undefined

  if (Array.isArray(parsed)) {
    return extractSearchResultsArray(parsed, argsQuery)
  }

  if (typeof parsed.error === 'string') {
    return []
  }

  const parsedQuery = typeof parsed.query === 'string' && parsed.query.trim() ? parsed.query.trim() : undefined
  const query = argsQuery ?? parsedQuery

  const snapshots: KbCitationSnapshot[] = []
  if (Array.isArray(parsed.results)) {
    snapshots.push(...extractSearchResultsArray(parsed.results, query))
  } else if (Array.isArray(parsed.searchResults)) {
    snapshots.push(...extractSearchResultsArray(parsed.searchResults, query))
  }

  if (Array.isArray(parsed.chunks)) {
    const fileId = parsed.fileId
    const filename = typeof parsed.filename === 'string' ? parsed.filename : ''
    const kbId = isPositiveInt(parsed.kbId) ? parsed.kbId : undefined
    const kbName = typeof parsed.kbName === 'string' && parsed.kbName ? parsed.kbName : undefined
    if (isPositiveInt(fileId) && filename) {
      for (const rawChunk of parsed.chunks) {
        const chunk = asRecord(rawChunk)
        if (!chunk) continue
        const chunkIndex = chunk.chunkIndex
        const text = typeof chunk.text === 'string' ? chunk.text : ''
        if (!isNonNegativeInt(chunkIndex)) {
          continue
        }
        const pageStart = isPositiveInt(chunk.pageStart) ? chunk.pageStart : undefined
        const pageEnd = isPositiveInt(chunk.pageEnd) ? chunk.pageEnd : undefined
        snapshots.push({
          ...(kbId !== undefined ? { kbId } : {}),
          ...(kbName ? { kbName } : {}),
          fileId,
          filename,
          chunkIndex,
          text,
          ...(typeof chunk.sectionPath === 'string' && chunk.sectionPath ? { sectionPath: chunk.sectionPath } : {}),
          ...(pageStart !== undefined ? { pageStart } : {}),
          ...(pageStart !== undefined && pageEnd !== undefined ? { pageEnd } : {}),
        })
      }
    }
  }

  return snapshots
}

function createKbCitationAccumulator() {
  const map = new Map<string, KbCitationSnapshot>()
  const fallbackOwnerKb = new Map<string, number>()
  const ambiguousFallback = new Set<string>()

  function add(message: Pick<Message, 'contentParts'>): boolean {
    const parts = message.contentParts
    if (!parts?.length) return false
    let added = false
    for (const part of parts) {
      if (part.type !== 'tool-call') continue
      const extracted = extractKbCitationsFromToolCallPart(part)
      if (extracted.length > 0) added = true
      for (const snapshot of extracted) {
        const fKey = fallbackKey(snapshot.fileId, snapshot.chunkIndex)
        if (isPositiveInt(snapshot.kbId)) {
          const eKey = exactKey(snapshot.kbId, snapshot.fileId, snapshot.chunkIndex)
          map.set(eKey, mergeSnapshots(map.get(eKey), snapshot))

          const existingOwner = fallbackOwnerKb.get(fKey)
          if (existingOwner === undefined) {
            fallbackOwnerKb.set(fKey, snapshot.kbId)
            if (!ambiguousFallback.has(fKey)) {
              map.set(fKey, mergeSnapshots(map.get(fKey), snapshot))
            }
          } else if (existingOwner === snapshot.kbId) {
            if (!ambiguousFallback.has(fKey)) {
              map.set(fKey, mergeSnapshots(map.get(fKey), snapshot))
            }
          } else {
            ambiguousFallback.add(fKey)
            map.delete(fKey)
          }
        } else {
          const lKey = legacyKey(snapshot.fileId, snapshot.chunkIndex)
          map.set(lKey, mergeSnapshots(map.get(lKey), snapshot))
        }
      }
    }
    return added
  }

  return { map, add }
}

export function extractKbCitationsFromMessages(
  messages: Iterable<Pick<Message, 'contentParts'>>
): Map<string, KbCitationSnapshot> {
  const accumulator = createKbCitationAccumulator()
  for (const message of messages) {
    accumulator.add(message)
  }
  return accumulator.map
}

export function extractKbCitationsByMessage(
  messages: Iterable<Pick<Message, 'id' | 'contentParts'>>
): Map<string, ReadonlyMap<string, KbCitationSnapshot>> {
  const accumulator = createKbCitationAccumulator()
  const byMessage = new Map<string, ReadonlyMap<string, KbCitationSnapshot>>()
  for (const message of messages) {
    if (accumulator.add(message)) {
      byMessage.set(message.id, new Map(accumulator.map))
    }
  }
  return byMessage
}

export function extractKbCitationsFromMessage(message: Pick<Message, 'contentParts'>): Map<string, KbCitationSnapshot> {
  return extractKbCitationsFromMessages([message])
}
