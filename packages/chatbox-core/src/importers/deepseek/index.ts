import type { SessionService } from '../../application/session/SessionService'
import { createSessionMetaRecord } from '../../application/session/session-metadata'
import type { BackupHostOptions } from '../../backup-host'
import type { BackupCodec, BackupWorkspace } from '../../backup-v3'
import { type ByteSink, type ByteSource, readFileBytes, readZipFileEntries } from '../../io'
import type { SessionRowImportBatch, SessionRowImportWriter } from '../../ports/session-row-transfer'
import type { SessionMetaRecord } from '../../types'
import { isAbortError, throwIfAborted } from '../../utils/abort'
import { createTaskYielder } from '../../utils/task-yield'
import { convertDeepSeekSession, type SourceFile, sourceSession } from './convert'

export { type ImportedSource, sourcesSchema } from './convert'
export type DeepSeekImportFolder = { id: string } | { name: string }

/** Share pages contain a single public conversation, not an account export. */
export function isDeepSeekShareUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.hostname === 'chat.deepseek.com' && /^\/share(?:\/|$)/.test(url.pathname)
  } catch {
    return false
  }
}
export interface DeepSeekImportIssue {
  session?: string
  code: string
  detail?: string
}
export interface DeepSeekImportResult {
  total: number
  processed: number
  importedSessions: number
  importedMessages: number
  importedImages: number
  importedConversations: { id: string; name: string }[]
  skippedSessions: number
  issueCount: number
  issues: DeepSeekImportIssue[]
  cancelled: boolean
  error?: string
  firstSessionId?: string
  cleanupPending?: boolean
  refreshPending?: boolean
}
export interface DeepSeekImportProgress {
  phase: 'reading' | 'preparing' | 'importing' | 'cleaning'
  total: number
  processed: number
  importedSessions: number
  extractedFiles: number
  extractedBytes: number
}
export interface DeepSeekArchive {
  sessions: { path: string; file: string }[]
}
export interface DeepSeekImportHost {
  jobId: string
  workspace: BackupWorkspace
  rows: Pick<BackupHostOptions['rows'], 'initialize' | 'stageImportRows' | 'createImportBatch'>
  metadata: Pick<BackupHostOptions['metadata'], 'createMany'>
  resources: BackupHostOptions['resources']
  getSettings?: BackupHostOptions['getSettings']
  folders?: Pick<SessionService, 'updateSessionFolders'>
}
const decode = (bytes: Uint8Array, codec?: BackupCodec) =>
  codec ? codec.decodeUtf8(bytes) : new TextDecoder('utf-8', { fatal: true }).decode(bytes)
async function readJson(workspace: BackupWorkspace, name: string, codec?: BackupCodec): Promise<unknown> {
  const file = await workspace.openFile(name)
  try {
    return JSON.parse(decode(await readFileBytes(file, 0, file.size), codec))
  } finally {
    await file.close()
  }
}

export async function inspectDeepSeekArchive(
  source: ByteSource,
  signal?: AbortSignal,
  codec?: BackupCodec
): Promise<number> {
  let version: unknown,
    count = 0
  await readZipFileEntries(
    source,
    (entry) => {
      if (entry.path === 'manifest.json')
        version = (JSON.parse(decode(entry.data, codec)) as { export_format_version?: unknown }).export_format_version
    },
    {
      bounded: true,
      signal,
      filter: (path) => {
        if (/^chat_sessions\/[^/]+\.json$/.test(path)) count++
        return path === 'manifest.json'
      },
    }
  )
  if (version !== 3) throw new Error('Unsupported DeepSeek export. Please select a version 3 ZIP archive.')
  return count
}

async function extract(
  source: ByteSource,
  workspace: BackupWorkspace,
  signal?: AbortSignal,
  codec?: BackupCodec,
  onProgress?: (files: number, bytes: number) => void
): Promise<DeepSeekArchive> {
  const sessions: DeepSeekArchive['sessions'] = []
  let version: unknown,
    sequence = 0,
    files = 0,
    bytes = 0
  await readZipFileEntries(
    source,
    (entry) => {
      version = (JSON.parse(decode(entry.data, codec)) as { export_format_version?: unknown }).export_format_version
      if (version !== 3) throw new Error('Unsupported DeepSeek export. Please select a version 3 ZIP archive.')
    },
    {
      bounded: true,
      signal,
      filter: (path) => path === 'manifest.json' || SESSION_PATH.test(path) || ATTACHMENT_PATH.test(path),
      streamEntry: (path) => path !== 'manifest.json',
      onStreamEntry: async (entry) => {
        const session = SESSION_PATH.test(entry.path),
          name = `deepseek-${sequence}`
        // Only image attachments are imported; other attachments are read through without being stored.
        let sink: ByteSink | null = session ? await workspace.createFile(name) : null,
          head: Uint8Array | null = session ? null : new Uint8Array(0)
        const sniff = async (data: Uint8Array) => {
          head = null
          if (imageMime(data.subarray(0, 16))) sink = await workspace.createFile(name)
        }
        try {
          for await (const chunk of entry.data) {
            throwIfAborted(signal)
            bytes += chunk.length
            let data = chunk
            if (head) {
              data = concatBytes(head, chunk)
              if (data.length < 16) {
                head = data
                continue
              }
              await sniff(data)
            }
            await sink?.write(data)
            onProgress?.(files, bytes)
          }
          if (head) {
            const rest: Uint8Array = head
            await sniff(rest)
            await sink?.write(rest)
          }
          await sink?.close()
          files++
          onProgress?.(files, bytes)
        } catch (error) {
          await sink?.abort()
          throw error
        }
        if (!sink) return
        sequence++
        await workspace.put('deepseek-paths', entry.path.normalize('NFC'), name)
        if (session) sessions.push({ path: entry.path, file: name })
      },
    }
  )
  if (version !== 3) throw new Error('Unsupported DeepSeek export. Please select a version 3 ZIP archive.')
  return { sessions }
}

const SESSION_PATH = /^chat_sessions\/[^/]+\.json$/
const ATTACHMENT_PATH = /^chat_sessions\/[^/]+_files\//
function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (!a.length) return b
  const out = new Uint8Array(a.length + b.length)
  out.set(a)
  out.set(b, a.length)
  return out
}

const failureDetail = (error: unknown) => (error instanceof Error ? error.message.slice(0, 300) : 'Import failed')

function imageMime(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg'
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png'
  const text = String.fromCharCode(...bytes)
  if (text.startsWith('GIF8')) return 'image/gif'
  if (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP') return 'image/webp'
  if (text.slice(4, 8) === 'ftyp' && ['avif', 'avis'].includes(text.slice(8, 12))) return 'image/avif'
  return null
}

/** Small conversations commit in shared atomic batches. Cancellation keeps every conversation queued before it. */
export async function importDeepSeekArchive(options: {
  source: ByteSource
  host: DeepSeekImportHost
  createId(): string
  codec?: BackupCodec
  signal?: AbortSignal
  onProgress?(progress: DeepSeekImportProgress): void
  failureLabel: string
  folder?: DeepSeekImportFolder
  /** Conversation count from `inspectDeepSeekArchive` of this same source; skips repeating that scan. */
  total?: number
}): Promise<DeepSeekImportResult> {
  const { host, signal } = options
  const result: DeepSeekImportResult = {
    total: 0,
    processed: 0,
    importedSessions: 0,
    importedMessages: 0,
    importedImages: 0,
    importedConversations: [],
    skippedSessions: 0,
    issueCount: 0,
    issues: [],
    cancelled: false,
  }
  const issue = (value: DeepSeekImportIssue) => {
    result.issueCount++
    if (result.issues.length < 100) result.issues.push(value)
  }
  let extractedFiles = 0,
    extractedBytes = 0,
    lastReadingProgressAt = Date.now()
  const notify = (phase: DeepSeekImportProgress['phase']) =>
    options.onProgress?.({
      phase,
      total: result.total,
      processed: result.processed,
      importedSessions: result.importedSessions,
      extractedFiles,
      extractedBytes,
    })
  const yieldTask = createTaskYielder()
  let batch: SessionRowImportBatch | undefined
  const publications = new Set<Promise<void>>()
  const listed: { meta: SessionMetaRecord; name: string }[] = []
  const listCommitted = async () => {
    if (!listed.length) return
    const entries = listed.splice(0)
    try {
      await host.metadata.createMany(entries.map((entry) => entry.meta))
    } catch (error) {
      for (const entry of entries) issue({ session: entry.name, code: 'session-list', detail: failureDetail(error) })
    }
  }
  try {
    notify('reading')
    result.total = options.total ?? (await inspectDeepSeekArchive(options.source, signal, options.codec))
    const archive = await extract(options.source, host.workspace, signal, options.codec, (files, bytes) => {
      extractedFiles = files
      extractedBytes = bytes
      const now = Date.now()
      if (now - lastReadingProgressAt >= 100) {
        lastReadingProgressAt = now
        notify('reading')
      }
    })
    notify('reading')
    const stageImportRows = host.rows.stageImportRows
    if (!stageImportRows) throw new Error('Conversation import is unavailable')
    batch = host.rows.createImportBatch?.(host.jobId) ?? {
      stageImportRows: (record) => stageImportRows.call(host.rows, record, host.jobId),
      commit: async () => {},
    }
    notify('preparing')
    await host.rows.initialize()
    let folderId: string | undefined
    const folder = options.folder
    if (folder && archive.sessions.length > 0) {
      if (!host.folders) throw new Error('Import folders are unavailable')
      const newId = 'name' in folder ? options.createId() : undefined
      const folders = await host.folders.updateSessionFolders((current) => {
        if ('id' in folder) return null
        if (current.some((item) => item.name === folder.name && !item.workingDirectory && !item.copilotId)) return null
        return [...current, { id: newId!, name: folder.name }]
      })
      folderId = (
        'id' in folder
          ? folders.find((item) => item.id === folder.id)
          : folders.find((item) => item.name === folder.name && !item.workingDirectory && !item.copilotId)
      )?.id
      if (!folderId) throw new Error('The selected folder is unavailable. Please select another folder.')
    }
    const batchTime = Date.now()
    for (const [index, entry] of archive.sessions.entries()) {
      throwIfAborted(signal)
      notify('importing')
      const sessionId = options.createId(),
        importedAt = Date.now()
      let writer: SessionRowImportWriter | undefined
      let queued = false,
        title = entry.path
      const images = new Map<string, string>()
      try {
        const raw = sourceSession.parse(await readJson(host.workspace, entry.file, options.codec))
        if (raw.id !== entry.path.slice('chat_sessions/'.length, -'.json'.length))
          throw new Error('Conversation identity mismatch')
        title = raw.title || entry.path
        const defaults = host.getSettings?.()
        const converted = await convertDeepSeekSession(raw, {
          sessionId,
          importedAt,
          failureLabel: options.failureLabel,
          signal,
          model: defaults?.defaultChatModel
            ? { provider: defaults.defaultChatModel.provider, modelId: defaults.defaultChatModel.model }
            : undefined,
          issue: (value) => issue({ ...value, session: title }),
          resolveImage: async (file: SourceFile) => {
            throwIfAborted(signal)
            if (images.has(file.id)) return images.get(file.id)!
            const path = file.export_path?.normalize('NFC')
            const sourceId = entry.path.slice('chat_sessions/'.length, -'.json'.length)
            if (!path?.startsWith(`chat_sessions/${sourceId}_files/`)) return null
            const name = await host.workspace.get('deepseek-paths', path)
            if (!name) return null
            const input = await host.workspace.openFile(name)
            try {
              const mimeType = imageMime(await readFileBytes(input, 0, Math.min(16, input.size)))
              if (!mimeType) return null
              const key = `picture:${options.createId()}`
              const sink = await host.resources.stage(host.jobId, {
                type: 'resource',
                resourceId: key,
                path,
                mimeType,
                contentType: 'binary',
                size: input.size,
              })
              try {
                if (input.chunks)
                  for await (const chunk of input.chunks()) {
                    throwIfAborted(signal)
                    await sink.write(chunk)
                  }
                else
                  for (let offset = 0; offset < input.size; offset += 65536) {
                    throwIfAborted(signal)
                    await sink.write(await readFileBytes(input, offset, Math.min(65536, input.size - offset)))
                  }
                await sink.close()
                await host.resources.publish(host.jobId, key)
              } catch (error) {
                await sink.abort().catch(() => {})
                throw error
              }
              images.set(file.id, key)
              return key
            } finally {
              await input.close()
            }
          },
        })
        title = converted.record.name || entry.path
        if (folderId) converted.record.folderId = folderId
        writer = await batch.stageImportRows(converted.record)
        await writer.appendThread(converted.thread)
        for (let offset = 0; offset < converted.rows.length; offset += 128) {
          throwIfAborted(signal)
          await writer.appendRows(
            converted.rows.slice(offset, offset + 128).map((message) => ({ kind: 'message', message }))
          )
          await yieldTask()
        }
        const prepared = await writer.prepare((value) => issue({ session: title, code: value.reason }))
        if (prepared?.skipSession) throw new Error('No usable messages')
        throwIfAborted(signal)
        const published = writer,
          name = title,
          imageCount = images.size,
          messageCount = converted.sourceMessageCount,
          // Preserve ZIP entry order in Chatbox's descending session list.
          meta = createSessionMetaRecord(converted.record, batchTime - index / Math.max(1, result.total), importedAt)
        // Settles when the batch holding this conversation commits.
        const publication = writer.publish().then(
          () => {
            result.importedSessions++
            result.importedMessages += messageCount
            result.importedImages += imageCount
            result.firstSessionId ??= sessionId
            result.importedConversations.push({ id: sessionId, name })
            listed.push({ meta, name })
          },
          async (error: unknown) => {
            result.skippedSessions++
            issue({ session: name, code: 'skipped-session', detail: failureDetail(error) })
            await published.dispose().catch(() => {})
          }
        )
        queued = true
        // Stores without shared batches keep one publication in flight.
        if (!host.rows.createImportBatch) await publication
        publications.add(publication)
        void publication.finally(() => publications.delete(publication))
      } catch (error) {
        if (isAbortError(error) || signal?.aborted) throw error
        result.skippedSessions++
        issue({ session: title, code: 'skipped-session', detail: failureDetail(error) })
      } finally {
        if (!queued) await writer?.dispose()
      }
      result.processed++
      await listCommitted()
      notify('importing')
      await yieldTask()
    }
  } catch (error) {
    if (isAbortError(error) || signal?.aborted) result.cancelled = true
    else result.error = error instanceof Error ? error.message : 'Import failed'
  } finally {
    // Conversations queued before a stop or failure are still committed and kept.
    await batch?.commit().catch(() => {})
    await Promise.all(publications)
    await listCommitted()
    notify('cleaning')
    try {
      await host.resources.cleanup(host.jobId)
      await host.workspace.dispose()
    } catch {
      result.cleanupPending = true
    }
  }
  return result
}
