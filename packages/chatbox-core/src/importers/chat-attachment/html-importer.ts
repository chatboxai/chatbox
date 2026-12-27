import { z } from 'zod'
import { defaultBackupCodec } from '../../backup-v3/codec'
import { parseBackupRecord } from '../../backup-v3/schema'
import type {
  BackupBusinessRecord,
  BackupCodec,
  BackupMessage,
  BackupSession,
  BackupThread,
} from '../../backup-v3/types'
import { type ByteSource, readFileBytes } from '../../io'
import type { Message, MessageContentParts, MessageRole } from '../../types/session'
import { throwIfAborted } from '../../utils/abort'
import { hasHtmlClass, htmlNodeToMarkdown, isHtmlElement } from './html-to-markdown'
import { publishSingleSessionRecords, stripUtf8Bom } from './session-importer'
import type { HtmlDocumentParser, HtmlElementLike, SingleSessionImportHost, SingleSessionImportResult } from './types'

const MAX_HTML_BYTES = 100 * 1024 * 1024
const MAX_INLINE_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_TOTAL_IMAGE_BYTES = 100 * 1024 * 1024
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'])
const ROLE_HEADER_PATTERN = /^(SYSTEM|USER|ASSISTANT|TOOL)\s*:\s*$/i
const THREAD_TITLE_PREFIX = /^\d+\.\s*/
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const BASE64_LOOKUP = new Int16Array(128).fill(-1)
for (let i = 0; i < BASE64_ALPHABET.length; i++) {
  BASE64_LOOKUP[BASE64_ALPHABET.charCodeAt(i)] = i
}

const interactiveDataSchema = z.object({
  messages: z.array(
    z.object({
      id: z.string().min(1),
      html: z.string(),
      isSummary: z.boolean().optional(),
    })
  ),
  forks: z
    .array(
      z.object({
        id: z.string().min(1),
        position: z.number().int().nonnegative(),
        lists: z.array(
          z.object({
            id: z.string().min(1),
            messages: z.array(z.string()),
          })
        ),
      })
    )
    .default([]),
  threads: z.array(
    z.object({
      name: z.string(),
      messages: z.array(z.string()),
    })
  ),
})

type InteractiveFork = z.infer<typeof interactiveDataSchema>['forks'][number]

function decodeBase64(input: string): Uint8Array | null {
  const cleaned = input.replace(/\s+/g, '')
  if (cleaned.length === 0 || cleaned.length % 4 === 1) return null
  let padding = 0
  if (cleaned.endsWith('==')) padding = 2
  else if (cleaned.endsWith('=')) padding = 1
  const outLength = Math.floor((cleaned.length * 3) / 4) - padding
  const out = new Uint8Array(outLength)
  let outIndex = 0
  for (let i = 0; i < cleaned.length; i += 4) {
    const c0 = cleaned.charCodeAt(i)
    const c1 = cleaned.charCodeAt(i + 1)
    const c2 = i + 2 < cleaned.length ? cleaned.charCodeAt(i + 2) : 61
    const c3 = i + 3 < cleaned.length ? cleaned.charCodeAt(i + 3) : 61
    const v0 = c0 < 128 ? BASE64_LOOKUP[c0] : -1
    const v1 = c1 < 128 ? BASE64_LOOKUP[c1] : -1
    const v2 = c2 === 61 ? 0 : c2 < 128 ? BASE64_LOOKUP[c2] : -1
    const v3 = c3 === 61 ? 0 : c3 < 128 ? BASE64_LOOKUP[c3] : -1
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return null
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3
    if (outIndex < outLength) out[outIndex++] = (triple >> 16) & 0xff
    if (outIndex < outLength) out[outIndex++] = (triple >> 8) & 0xff
    if (outIndex < outLength) out[outIndex++] = triple & 0xff
  }
  return out
}

function parseDataImageUrl(src: string): { mimeType: string; bytes: Uint8Array } | null {
  const match = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(src.trim())
  if (!match) return null
  const rawMime = match[1].trim().toLowerCase()
  const mimeType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime
  if (!ALLOWED_IMAGE_MIMES.has(mimeType)) return null
  const estimatedBytes = Math.floor((match[2].length * 3) / 4)
  if (estimatedBytes > MAX_INLINE_IMAGE_BYTES) return null
  const bytes = decodeBase64(match[2])
  if (!bytes || bytes.length === 0 || bytes.length > MAX_INLINE_IMAGE_BYTES) return null
  return { mimeType, bytes }
}

interface ImageImportContext {
  host: SingleSessionImportHost
  createId: () => string
  signal?: AbortSignal
  stagedResourceIds: string[]
  totalImageBytes: number
}

async function stageInlineImage(src: string, ctx: ImageImportContext): Promise<string | null> {
  const parsed = parseDataImageUrl(src)
  if (!parsed) return null
  if (ctx.totalImageBytes + parsed.bytes.length > MAX_TOTAL_IMAGE_BYTES) return null
  throwIfAborted(ctx.signal)

  const key = `picture:${ctx.createId()}`
  const ext = parsed.mimeType.split('/')[1] || 'png'
  const sink = await ctx.host.resources.stage(ctx.host.jobId, {
    type: 'resource',
    resourceId: key,
    path: `html-inline/${key}.${ext}`,
    mimeType: parsed.mimeType,
    contentType: 'binary',
    size: parsed.bytes.length,
  })
  try {
    await sink.write(parsed.bytes)
    await sink.close()
    ctx.stagedResourceIds.push(key)
    ctx.totalImageBytes += parsed.bytes.length
    return key
  } catch (error) {
    await sink.abort().catch(() => undefined)
    throw error
  }
}

function extractRoleFromHeader(element: HtmlElementLike): MessageRole | null {
  if (element.tagName.toUpperCase() !== 'P') return null
  const bold = element.querySelector('b')
  const text = (bold?.textContent ?? element.textContent ?? '').trim()
  const match = ROLE_HEADER_PATTERN.exec(text)
  if (!match) return null
  return match[1].toLowerCase() as MessageRole
}

function isAttachmentsBlock(element: HtmlElementLike): boolean {
  if (element.tagName.toUpperCase() !== 'DIV') return false
  const firstP = element.querySelector('p')
  if (!firstP || (firstP.textContent ?? '').trim() !== 'Attachments:') return false
  return element.querySelector('ul') !== null
}

function formatAttachmentsBlock(element: HtmlElementLike): string {
  const names: string[] = []
  const items = element.querySelectorAll('li')
  for (let i = 0; i < items.length; i++) {
    const name = (items[i].textContent ?? '').trim()
    if (name) names.push(name)
  }
  if (names.length === 0) return ''
  return `Attachments:\n${names.map((name) => `- ${name}`).join('\n')}`
}

function isToolCallBlock(element: HtmlElementLike): boolean {
  if (element.tagName.toUpperCase() !== 'DIV') return false
  if (!hasHtmlClass(element, 'bg-slate-50')) return false
  const firstP = element.querySelector('p')
  if (!firstP) return false
  return /\(state:\s*[^)]+\)/.test(firstP.textContent ?? '')
}

function formatToolCallBlock(element: HtmlElementLike): string {
  const lines: string[] = []
  for (let i = 0; i < element.childNodes.length; i++) {
    const child = element.childNodes[i]
    if (!isHtmlElement(child)) continue
    const tag = child.tagName.toUpperCase()
    const text = (child.textContent ?? '').trim()
    if (!text) continue
    if (tag === 'PRE') {
      lines.push(`\`\`\`\n${text}\n\`\`\``)
    } else if (lines.length === 0) {
      lines.push(`Tool Call: ${text}`)
    } else {
      lines.push(`${text}:`)
    }
  }
  return lines.join('\n')
}

async function parseMessageElement(
  element: HtmlElementLike,
  fallbackId: string,
  isSummary: boolean,
  ctx: ImageImportContext
): Promise<Message | null> {
  let role: MessageRole | null = null
  let roleHeaderElement: HtmlElementLike | null = null

  for (let i = 0; i < element.childNodes.length; i++) {
    const child = element.childNodes[i]
    if (!isHtmlElement(child)) continue
    const detected = extractRoleFromHeader(child)
    if (detected) {
      role = detected
      roleHeaderElement = child
      break
    }
  }

  if (!role) return null

  const contentParts: MessageContentParts = []
  const appendText = (text: string) => {
    const trimmed = text.trim()
    if (!trimmed) return
    const previous = contentParts[contentParts.length - 1]
    if (previous && previous.type === 'text') {
      previous.text = `${previous.text}\n\n${trimmed}`
    } else {
      contentParts.push({ type: 'text', text: trimmed })
    }
  }

  for (let i = 0; i < element.childNodes.length; i++) {
    const child = element.childNodes[i]
    if (child === roleHeaderElement) continue
    if (!isHtmlElement(child)) {
      if (child.nodeType === 3) appendText(child.textContent ?? '')
      continue
    }

    const tag = child.tagName.toUpperCase()
    if (tag === 'IMG') {
      const src = (child.getAttribute('src') ?? '').trim()
      if (src.startsWith('data:')) {
        const storageKey = await stageInlineImage(src, ctx)
        if (storageKey) {
          contentParts.push({ type: 'image', storageKey })
        }
      } else if (src) {
        const alt = (child.getAttribute('alt') ?? '').replaceAll(']', '\\]')
        appendText(`![${alt}](${src})`)
      }
      continue
    }

    if (isAttachmentsBlock(child)) {
      appendText(formatAttachmentsBlock(child))
      continue
    }

    if (isToolCallBlock(child)) {
      appendText(formatToolCallBlock(child))
      continue
    }

    const nestedImages = child.querySelectorAll('img')
    const dataImageKeys: string[] = []
    for (let j = 0; j < nestedImages.length; j++) {
      const src = nestedImages[j].getAttribute('src') ?? ''
      if (src.startsWith('data:')) {
        const storageKey = await stageInlineImage(src, ctx)
        if (storageKey) dataImageKeys.push(storageKey)
      }
    }

    const markdown = htmlNodeToMarkdown(child)
    if (markdown) appendText(markdown)
    for (const storageKey of dataImageKeys) {
      contentParts.push({ type: 'image', storageKey })
    }
  }

  if (contentParts.length === 0) {
    contentParts.push({ type: 'text', text: '' })
  }

  return {
    id: fallbackId,
    role,
    contentParts,
    ...(isSummary ? { isSummary: true } : {}),
  }
}

function extractDocumentSessionName(doc: ReturnType<HtmlDocumentParser>, fileName?: string): string {
  const h1Span = doc.querySelector('h1 span')
  const h1Text = (h1Span?.textContent ?? '').trim()
  if (h1Text) return h1Text
  const titleText = (doc.title ?? '').trim()
  if (titleText) return titleText
  if (fileName) {
    const stripped = fileName.replace(/\.(html?|xhtml)$/i, '').trim()
    if (stripped) return stripped
  }
  return 'Imported Chat'
}

function buildDefaultSettings(host: SingleSessionImportHost): NonNullable<BackupSession['settings']> {
  const defaults = host.getSettings?.()
  if (!defaults?.defaultChatModel) return {}
  return {
    provider: defaults.defaultChatModel.provider,
    modelId: defaults.defaultChatModel.model,
  }
}

function isStaticMessageDiv(element: HtmlElementLike): boolean {
  if (element.tagName.toUpperCase() !== 'DIV') return false
  if (hasHtmlClass(element, 'chatbox-export-message')) return true
  if (!hasHtmlClass(element, 'mb-4')) return false
  for (let i = 0; i < element.childNodes.length; i++) {
    const child = element.childNodes[i]
    if (!isHtmlElement(child)) continue
    return extractRoleFromHeader(child) !== null
  }
  return false
}

function buildRowRecordsFromParsedThreads(options: {
  sessionId: string
  sessionName: string
  settings: NonNullable<BackupSession['settings']>
  threads: Array<{ name: string; messages: Message[] }>
  messageMap?: ReadonlyMap<string, Message>
  forks?: readonly InteractiveFork[]
  createId: () => string
  importedAt: number
}): BackupBusinessRecord[] {
  const { sessionId, sessionName, settings, threads, messageMap, forks, createId, importedAt } = options
  const activeThreadId = createId()
  const session: BackupSession = {
    id: sessionId,
    name: sessionName,
    type: 'chat',
    activeThreadId,
    settings,
  }

  const forksByPivot = new Map<string, InteractiveFork>()
  if (forks) {
    for (const fork of forks) {
      if (fork.lists.length > 1) forksByPivot.set(fork.id, fork)
    }
  }

  const threadRecords: BackupThread[] = []
  const messageRecords: BackupMessage[] = []
  const seenMessageIds = new Set<string>()
  let messageSeq = 0

  const emitPath = (
    threadId: string,
    messages: Message[],
    initialParentId: string | null,
    initialBranchId: string | null,
    initialSiblingOrder: number
  ) => {
    const createdRows: BackupMessage[] = []
    let parentId = initialParentId

    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i]
      if (seenMessageIds.has(msg.id)) continue
      seenMessageIds.add(msg.id)
      const ts = importedAt + ++messageSeq
      const row: BackupMessage = {
        sessionId,
        threadId,
        messageId: msg.id,
        parentMessageId: parentId,
        activeChildId: null,
        siblingOrder: i === 0 ? initialSiblingOrder : 0,
        kind: msg.isSummary ? 'summary' : 'message',
        createdAt: ts,
        updatedAt: ts,
        branchId: i === 0 ? initialBranchId : null,
        message: msg,
      }
      if (createdRows.length > 0) {
        createdRows[createdRows.length - 1].activeChildId = row.messageId
      }
      createdRows.push(row)
      messageRecords.push(row)
      parentId = row.messageId
    }

    if (!messageMap || forksByPivot.size === 0) return

    for (let i = 0; i < createdRows.length; i++) {
      const pivotRow = createdRows[i]
      const fork = forksByPivot.get(pivotRow.messageId)
      if (!fork) continue

      let branchPointIndex = i
      while (branchPointIndex + 1 < createdRows.length && createdRows[branchPointIndex + 1].kind === 'summary') {
        branchPointIndex++
      }
      const branchPointRow = createdRows[branchPointIndex]
      const activeChildRow = createdRows[branchPointIndex + 1] ?? null
      const safePosition = Math.min(fork.position, fork.lists.length - 1)
      const activeBranch = fork.lists[safePosition]

      branchPointRow.forkPivotId = pivotRow.messageId
      branchPointRow.forkCreatedAt = importedAt

      if (activeChildRow) {
        activeChildRow.branchId = activeBranch.id
        activeChildRow.siblingOrder = safePosition
      } else {
        branchPointRow.pendingBranchId = activeBranch.id
        branchPointRow.pendingBranchOrder = safePosition
      }

      for (let branchIndex = 0; branchIndex < fork.lists.length; branchIndex++) {
        if (branchIndex === safePosition) continue
        const branch = fork.lists[branchIndex]
        const branchMessages = branch.messages
          .map((id) => messageMap.get(id))
          .filter((msg): msg is Message => Boolean(msg))
        if (branchMessages.length > 0) {
          emitPath(threadId, branchMessages, branchPointRow.messageId, branch.id, branchIndex)
        }
      }
    }
  }

  for (let index = 0; index < threads.length; index++) {
    const thread = threads[index]
    const isActive = index === threads.length - 1
    const threadId = isActive ? activeThreadId : createId()
    const rootMessageId = thread.messages[0]?.id ?? null
    threadRecords.push({
      sessionId,
      threadId,
      threadOrder: isActive ? -1 : index,
      name: isActive && thread.name === sessionName ? null : thread.name,
      createdAt: importedAt - (threads.length - index),
      rootMessageId,
      compactionPoints: [],
    })
    emitPath(threadId, thread.messages, null, null, 0)
  }

  const records: BackupBusinessRecord[] = [
    { type: 'session', session },
    ...threadRecords.map((thread): BackupBusinessRecord => ({ type: 'thread', thread })),
    ...messageRecords.map((message): BackupBusinessRecord => ({ type: 'message', message })),
  ]
  for (const record of records) {
    parseBackupRecord(record)
  }
  return records
}

async function parseInteractiveHtmlRecords(
  rawDataText: string,
  sessionName: string,
  parseHtml: HtmlDocumentParser,
  ctx: ImageImportContext
): Promise<BackupBusinessRecord[]> {
  const parsed = interactiveDataSchema.parse(JSON.parse(rawDataText))
  const messageMap = new Map<string, Message>()

  for (const item of parsed.messages) {
    throwIfAborted(ctx.signal)
    const fragment = parseHtml(`<!DOCTYPE html><html><body>${item.html}</body></html>`)
    const container =
      fragment.querySelector('.chatbox-export-message') ?? fragment.querySelector('div.mb-4') ?? fragment.body
    if (!container) continue
    const message = await parseMessageElement(container, item.id, Boolean(item.isSummary), ctx)
    if (message) {
      messageMap.set(item.id, message)
    }
  }

  const resolvedThreads: Array<{ name: string; messages: Message[] }> = []
  for (const thread of parsed.threads) {
    const messages: Message[] = []
    for (const id of thread.messages) {
      const msg = messageMap.get(id)
      if (msg) messages.push(msg)
    }
    if (messages.length > 0) {
      resolvedThreads.push({ name: thread.name || sessionName, messages })
    }
  }

  if (resolvedThreads.length === 0) {
    throw new Error('No messages could be extracted from this HTML file.')
  }

  return buildRowRecordsFromParsedThreads({
    sessionId: ctx.createId(),
    sessionName,
    settings: buildDefaultSettings(ctx.host),
    threads: resolvedThreads,
    messageMap,
    forks: parsed.forks,
    createId: ctx.createId,
    importedAt: Date.now(),
  })
}

async function parseStaticHtmlRecords(
  doc: ReturnType<HtmlDocumentParser>,
  sessionName: string,
  ctx: ImageImportContext
): Promise<BackupBusinessRecord[]> {
  const root = doc.querySelector('.prose-sm') ?? doc.body
  if (!root) throw new Error('No messages could be extracted from this HTML file.')

  const parsedThreads: Array<{ name: string; messages: Message[] }> = []
  let currentThread: { name: string; messages: Message[] } | null = null

  const ensureThread = (name?: string) => {
    if (!currentThread) {
      currentThread = { name: name || sessionName, messages: [] }
      parsedThreads.push(currentThread)
    }
    return currentThread
  }

  for (let i = 0; i < root.childNodes.length; i++) {
    throwIfAborted(ctx.signal)
    const child = root.childNodes[i]
    if (!isHtmlElement(child)) continue
    const tag = child.tagName.toUpperCase()
    if (tag === 'H2') {
      const name = (child.textContent ?? '').trim().replace(THREAD_TITLE_PREFIX, '').trim() || sessionName
      currentThread = { name, messages: [] }
      parsedThreads.push(currentThread)
      continue
    }
    if (isStaticMessageDiv(child)) {
      const msg = await parseMessageElement(child, ctx.createId(), false, ctx)
      if (msg) ensureThread().messages.push(msg)
    }
  }

  const nonEmptyThreads = parsedThreads.filter((thread) => thread.messages.length > 0)
  if (nonEmptyThreads.length === 0) {
    throw new Error('No messages could be extracted from this HTML file.')
  }

  return buildRowRecordsFromParsedThreads({
    sessionId: ctx.createId(),
    sessionName,
    settings: buildDefaultSettings(ctx.host),
    threads: nonEmptyThreads,
    createId: ctx.createId,
    importedAt: Date.now(),
  })
}

export async function importChatboxHtmlFile(options: {
  source: ByteSource
  fileName?: string
  parseHtml: HtmlDocumentParser
  host: SingleSessionImportHost
  createId(): string
  codec?: BackupCodec
  signal?: AbortSignal
}): Promise<SingleSessionImportResult> {
  const { source, fileName, parseHtml, host, createId, signal } = options
  const codec = options.codec ?? defaultBackupCodec
  throwIfAborted(signal)

  if (source.size <= 0) {
    throw new Error('The HTML file is empty.')
  }
  if (source.size > MAX_HTML_BYTES) {
    throw new Error('The HTML file exceeds the maximum import size.')
  }

  const rawBytes = await readFileBytes(source, 0, source.size)
  throwIfAborted(signal)
  const htmlText = codec.decodeUtf8(stripUtf8Bom(rawBytes))
  const doc = parseHtml(htmlText)
  const sessionName = extractDocumentSessionName(doc, fileName)

  const ctx: ImageImportContext = {
    host,
    createId,
    signal,
    stagedResourceIds: [],
    totalImageBytes: 0,
  }

  try {
    const dataScript = doc.getElementById('chatbox-export-data')
    const records =
      dataScript && dataScript.textContent?.trim()
        ? await parseInteractiveHtmlRecords(dataScript.textContent, sessionName, parseHtml, ctx)
        : await parseStaticHtmlRecords(doc, sessionName, ctx)

    return await publishSingleSessionRecords({
      records,
      host,
      createId,
      signal,
      lossy: true,
      importedImages: ctx.stagedResourceIds.length,
      stagedResourceIds: ctx.stagedResourceIds,
      skipResourceCheck: true,
    })
  } finally {
    await host.resources.cleanup(host.jobId).catch(() => undefined)
  }
}
