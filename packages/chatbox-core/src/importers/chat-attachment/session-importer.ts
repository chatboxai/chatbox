import { createSessionMetaRecord } from '../../application/session/session-metadata'
import { convertSession } from '../../backup-import/legacy'
import { LEGACY_JSON_BYTES } from '../../backup-import/readers'
import { defaultBackupCodec } from '../../backup-v3/codec'
import { backupResourceReferences } from '../../backup-v3/records'
import { BACKUP_V3_LIMITS, parseBackupRecord, portableBackupRecord, settleBackupRecord } from '../../backup-v3/schema'
import { decodeJson, sourceChunks } from '../../backup-v3/streams'
import type { BackupBusinessRecord, BackupCodec, BackupImportProjections } from '../../backup-v3/types'
import { type ByteSource, readFileBytes } from '../../io'
import type { SessionRowImportWriter, SessionStoredRow } from '../../ports/session-row-transfer'
import type { SessionRowRecord } from '../../session/session-tree/types'
import { throwIfAborted } from '../../utils/abort'
import { createTaskYielder } from '../../utils/task-yield'
import type { SingleSessionImportHost, SingleSessionImportResult } from './types'

export function stripUtf8Bom(bytes: Uint8Array): Uint8Array {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return bytes.subarray(3)
  }
  return bytes
}

async function* decodeFlexibleJsonLines(
  chunks: AsyncIterable<Uint8Array>,
  maxBytes: number,
  signal?: AbortSignal,
  codec: BackupCodec = defaultBackupCodec
): AsyncGenerator<unknown> {
  let parts: Uint8Array[] = []
  let size = 0
  let firstLine = true

  const parseLine = (raw: Uint8Array): unknown | undefined => {
    let slice = firstLine ? stripUtf8Bom(raw) : raw
    firstLine = false
    if (slice.length > 0 && slice[slice.length - 1] === 13) {
      slice = slice.subarray(0, slice.length - 1)
    }
    let onlyWhitespace = true
    for (let i = 0; i < slice.length; i++) {
      const b = slice[i]
      if (b !== 32 && b !== 9 && b !== 10 && b !== 13) {
        onlyWhitespace = false
        break
      }
    }
    if (onlyWhitespace) return undefined
    return decodeJson(slice, codec)
  }

  const concatParts = (tail?: Uint8Array): Uint8Array => {
    const total = size + (tail?.length ?? 0)
    if (!parts.length) return tail ?? new Uint8Array(0)
    const merged = new Uint8Array(total)
    let offset = 0
    for (const pending of parts) {
      merged.set(pending, offset)
      offset += pending.length
    }
    if (tail) merged.set(tail, offset)
    return merged
  }

  for await (const chunk of chunks) {
    throwIfAborted(signal)
    let start = 0
    for (let index = 0; index < chunk.length; index++) {
      if (chunk[index] !== 10) continue
      const part = chunk.subarray(start, index)
      const length = size + part.length
      if (length + 1 > maxBytes) throw new Error('Backup record exceeds its byte budget')
      const parsed = parseLine(concatParts(part))
      parts = []
      size = 0
      start = index + 1
      if (parsed !== undefined) yield parsed
    }
    if (start < chunk.length) {
      const tail = chunk.subarray(start)
      size += tail.length
      if (size + 1 > maxBytes) throw new Error('Backup record exceeds its byte budget')
      parts.push(tail)
    }
  }
  if (size > 0) {
    const parsed = parseLine(concatParts())
    if (parsed !== undefined) yield parsed
  }
}

async function resolveTargetSessionId(
  originalId: string,
  host: SingleSessionImportHost,
  createId: () => string
): Promise<{ sessionId: string; idRemapped: boolean }> {
  await host.metadata.initialize()
  const existingMeta = await host.metadata.getById(originalId)
  if (existingMeta) {
    return { sessionId: createId(), idRemapped: true }
  }
  const existingRevision = await host.rows.getRevision(originalId)
  if (existingRevision !== null) {
    return { sessionId: createId(), idRemapped: true }
  }
  return { sessionId: originalId, idRemapped: false }
}

async function countMissingResources(
  records: Iterable<BackupBusinessRecord>,
  host: SingleSessionImportHost,
  signal?: AbortSignal
): Promise<number> {
  const checked = new Set<string>()
  let missing = 0
  for (const record of records) {
    for (const ref of backupResourceReferences(record)) {
      if (checked.has(ref.storageKey)) continue
      checked.add(ref.storageKey)
      throwIfAborted(signal)
      const opened = await host.resources.open(ref.storageKey)
      if (opened) {
        await opened.source.close().catch(() => undefined)
      } else {
        missing++
      }
    }
  }
  return missing
}

export async function publishSingleSessionRecords(options: {
  records: BackupBusinessRecord[]
  forks?: BackupImportProjections['forks']
  host: SingleSessionImportHost
  createId(): string
  signal?: AbortSignal
  lossy: boolean
  importedImages?: number
  stagedResourceIds?: readonly string[]
  skipResourceCheck?: boolean
}): Promise<SingleSessionImportResult> {
  const { records, forks, host, createId, signal, lossy } = options
  if (records.length === 0 || records[0].type !== 'session') {
    throw new Error('Conversation header is missing')
  }

  const stageImportRows = host.rows.stageImportRows
  if (!stageImportRows) throw new Error('Conversation import is unavailable')

  await host.rows.initialize()

  const headerRecord = records[0]
  const originalId = headerRecord.session.id
  const { sessionId: targetSessionId, idRemapped } = await resolveTargetSessionId(originalId, host, createId)

  const settledRecords: BackupBusinessRecord[] = []
  for (const entry of records) {
    const portable = portableBackupRecord(entry)
    const settled = settleBackupRecord(portable.record)
    if (settled.type === 'session') {
      const { archivedAt: _archivedAt, hidden: _hidden, ...restSession } = settled.session
      settledRecords.push({
        ...settled,
        session: {
          ...restSession,
          id: targetSessionId,
        },
      })
    } else if (settled.type === 'thread') {
      settledRecords.push({
        type: 'thread',
        thread: {
          ...settled.thread,
          sessionId: targetSessionId,
        },
      })
    } else if (settled.type === 'message') {
      settledRecords.push({
        type: 'message',
        message: {
          ...settled.message,
          sessionId: targetSessionId,
        },
      })
    }
  }

  const missingResources = options.skipResourceCheck ? 0 : await countMissingResources(settledRecords, host, signal)

  const first = settledRecords[0]
  if (first.type !== 'session') throw new Error('Conversation header is missing')

  const sessionRowRecord: SessionRowRecord = {
    ...first.session,
    storageFormat: 'rows',
    rowFormatVersion: 3,
    rowAuthority: 1,
  }

  const yieldTask = createTaskYielder()
  let writer: SessionRowImportWriter | undefined
  let published = false

  try {
    writer = await stageImportRows.call(host.rows, sessionRowRecord, host.jobId)
    let messageCount = 0
    let batch: SessionStoredRow[] = []

    const flush = async () => {
      if (!batch.length || !writer) return
      throwIfAborted(signal)
      await writer.appendRows(batch)
      batch = []
    }

    for (let i = 1; i < settledRecords.length; i++) {
      throwIfAborted(signal)
      const entry = settledRecords[i]
      if (entry.type === 'thread') {
        batch.push({
          kind: 'thread',
          thread: {
            ...entry.thread,
            activeLeafMessageId: null,
          },
        })
      } else if (entry.type === 'message') {
        messageCount++
        batch.push({
          kind: 'message',
          message: {
            ...entry.message,
            status: 'settled',
          },
        })
      }
      if (batch.length >= 128) {
        await flush()
        await yieldTask()
      }
    }
    await flush()

    const prepared = await writer.prepare(undefined, forks)
    if (prepared?.skipSession || (messageCount > 0 && prepared?.messageCount === 0)) {
      throw new Error('The conversation could not be restored because none of its messages are usable.')
    }

    throwIfAborted(signal)
    if (options.stagedResourceIds?.length) {
      for (const resourceId of options.stagedResourceIds) {
        throwIfAborted(signal)
        await host.resources.publish(host.jobId, resourceId)
      }
    }
    await writer.publish()
    published = true

    const now = Date.now()
    await host.metadata.createMany([createSessionMetaRecord(sessionRowRecord, now, now)])

    return {
      sessionId: targetSessionId,
      sessionName: sessionRowRecord.name,
      importedMessages: prepared?.messageCount ?? messageCount,
      importedImages: options.importedImages ?? 0,
      missingResources,
      lossy,
      idRemapped,
    }
  } finally {
    if (writer && !published) {
      await writer.dispose().catch(() => undefined)
    }
  }
}

export async function importChatboxSessionFile(options: {
  source: ByteSource
  kind: 'chatbox-session-jsonl' | 'chatbox-session-json'
  host: SingleSessionImportHost
  createId(): string
  codec?: BackupCodec
  signal?: AbortSignal
}): Promise<SingleSessionImportResult> {
  const { source, kind, host, createId, signal } = options
  const codec = options.codec ?? defaultBackupCodec
  throwIfAborted(signal)

  if (kind === 'chatbox-session-jsonl') {
    const records: BackupBusinessRecord[] = []
    let expectedSessionId: string | undefined
    for await (const raw of decodeFlexibleJsonLines(
      sourceChunks(source, signal),
      BACKUP_V3_LIMITS.maxRecordBytes,
      signal,
      codec
    )) {
      const parsed = parseBackupRecord(raw)
      if (parsed.type === 'session') {
        if (expectedSessionId !== undefined) {
          throw new Error('Only a single conversation is supported per JSONL file.')
        }
        expectedSessionId = parsed.session.id
        records.push(parsed)
      } else if (parsed.type === 'thread') {
        if (parsed.thread.sessionId !== expectedSessionId) {
          throw new Error('Thread does not belong to the conversation header.')
        }
        records.push(parsed)
      } else if (parsed.type === 'message') {
        if (parsed.message.sessionId !== expectedSessionId) {
          throw new Error('Message does not belong to the conversation header.')
        }
        records.push(parsed)
      }
    }
    if (records.length === 0) {
      throw new Error('Conversation header is missing')
    }
    return publishSingleSessionRecords({
      records,
      host,
      createId,
      signal,
      lossy: false,
    })
  }

  if (source.size > LEGACY_JSON_BYTES) {
    throw new Error('Conversation file exceeds its size budget')
  }
  const rawBytes = await readFileBytes(source, 0, source.size)
  throwIfAborted(signal)
  const parsed = decodeJson(stripUtf8Bom(rawBytes), codec)
  const converted = convertSession(parsed, undefined, {}, undefined, host.jobId)
  for (const record of converted.records) {
    parseBackupRecord(record)
  }
  return publishSingleSessionRecords({
    records: converted.records,
    forks: converted.forks,
    host,
    createId,
    signal,
    lossy: false,
  })
}
