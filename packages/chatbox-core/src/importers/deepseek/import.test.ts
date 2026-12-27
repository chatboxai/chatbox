import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import type { BackupWorkspace } from '../../backup-v3/types'
import { type NodeSessionRowSqlDatabase, openNodeSessionRowDatabase } from '../../persistence/node-sqlite.test-support'
import { SqlSessionRowStore } from '../../persistence/session-row-sql'
import type { SessionFolder, SessionMetaRecord } from '../../types'
import { convertDeepSeekSession } from './convert'
import {
  type DeepSeekImportHost,
  type DeepSeekImportProgress,
  importDeepSeekArchive,
  inspectDeepSeekArchive,
  isDeepSeekShareUrl,
} from './index'

const at = '2024-01-01T00:00:00Z'
const message = (id: number, parent_id: number | null, role = 'USER', text = String(id)) => ({
  id,
  parent_id,
  role,
  status: 'FINISHED',
  inserted_at: at,
  fragments: [{ type: role === 'USER' ? 'REQUEST' : 'RESPONSE', content: text }],
})
const session = (
  id = 'source',
  messages = [message(1, null), message(2, 1, 'ASSISTANT')],
  current = messages.at(-1)?.id ?? 0
) => ({
  id,
  title: id,
  pinned: false,
  inserted_at: at,
  updated_at: at,
  current_message_id: current,
  messages,
})
const archive = (sessions: Record<string, unknown>, extra: Record<string, Uint8Array> = {}) => {
  const entries: Record<string, Uint8Array> = { 'manifest.json': strToU8('{"export_format_version":3}') }
  for (const [id, value] of Object.entries(sessions))
    entries[`chat_sessions/${id}.json`] = strToU8(typeof value === 'string' ? value : JSON.stringify(value))
  return new Blob([Uint8Array.from(zipSync({ ...entries, ...extra }))])
}
function workspace(): BackupWorkspace {
  const files = new Map<string, Uint8Array>(),
    tables = new Map<string, string>()
  return {
    async createFile(name) {
      const chunks: Uint8Array[] = []
      return {
        write: async (bytes) => {
          chunks.push(bytes.slice())
        },
        close: async () => {
          const data = new Uint8Array(chunks.reduce((n, bytes) => n + bytes.length, 0))
          let offset = 0
          for (const chunk of chunks) {
            data.set(chunk, offset)
            offset += chunk.length
          }
          files.set(name, data)
        },
        abort: async () => {
          files.delete(name)
        },
      }
    },
    async openFile(name) {
      const data = files.get(name)
      if (!data) throw new Error('Missing temporary file')
      return {
        size: data.length,
        readBytes: async (offset, length) => data.slice(offset, offset + length),
        close: async () => {},
      }
    },
    async put(table, key, value) {
      const k = `${table}:${key}`
      if (tables.has(k)) return false
      tables.set(k, value)
      return true
    },
    async get(table, key) {
      return tables.get(`${table}:${key}`) ?? null
    },
    async *entries() {},
    async dispose() {
      files.clear()
      tables.clear()
    },
  }
}
const databases: NodeSessionRowSqlDatabase[] = []
afterEach(() => {
  for (const db of databases.splice(0)) db.close()
})
function host() {
  const db = openNodeSessionRowDatabase()
  databases.push(db)
  const rows = new SqlSessionRowStore(db),
    metadata: SessionMetaRecord[] = [],
    images = new Map<string, Uint8Array>()
  const metadataWrites = { count: 0 }
  const value: DeepSeekImportHost = {
    jobId: 'test-import',
    workspace: workspace(),
    rows,
    metadata: {
      createMany: async (entries) => {
        metadataWrites.count++
        metadata.push(...entries)
      },
    },
    resources: {
      open: async () => null,
      stage: async (_job, resource) => {
        const chunks: Uint8Array[] = []
        return {
          write: async (bytes) => {
            chunks.push(bytes.slice())
          },
          close: async () => {
            images.set(resource.resourceId, new Uint8Array(chunks.flatMap((chunk) => [...chunk])))
          },
          abort: async () => {},
        }
      },
      publish: async () => {},
      cleanup: async () => {},
    },
  }
  return { value, rows, metadata, images, db, metadataWrites }
}
let next = 0
const createId = () => `local-${++next}`
const options = { createId, failureLabel: 'Failed' }

describe('DeepSeek conversation import', () => {
  it.each([
    ['https://chat.deepseek.com/share/6eqqmujvn1tqt02zyx', true],
    ['https://CHAT.deepseek.com/share/abc?x=1', true],
    ['https://chat.deepseek.com/share', true],
    ['https://example.com/share/abc', false],
    ['https://chat.deepseek.com.evil.example/share/abc', false],
    ['https://example.com/export.zip?Signature=a%2Bb%3D', false],
    ['not a URL', false],
  ])('recognizes only DeepSeek share links: %s', (url, expected) => {
    expect(isDeepSeekShareUrl(url)).toBe(expected)
  })
  it.each(['new', 'reuse', 'existing'] as const)('files imported rows and metadata in the %s folder', async (mode) => {
    const target = host()
    let folders: SessionFolder[] = mode === 'new' ? [] : [{ id: 'existing-folder', name: 'DeepSeek imports' }]
    target.value.folders = {
      updateSessionFolders: async (update) => {
        folders = update(folders) ?? folders
        return folders
      },
    }
    const result = await importDeepSeekArchive({
      ...options,
      host: target.value,
      source: archive({ a: session('a'), b: session('b') }),
      folder: mode === 'existing' ? { id: 'existing-folder' } : { name: 'DeepSeek imports' },
    })
    expect(folders).toHaveLength(1)
    expect(result.importedConversations).toEqual([
      { id: target.metadata[0].id, name: 'a' },
      { id: target.metadata[1].id, name: 'b' },
    ])
    for (const meta of target.metadata) {
      expect(meta.folderId).toBe(folders[0].id)
      expect((await target.rows.readExportCommit(meta.id))?.record.folderId).toBe(folders[0].id)
    }
  })
  it('previews the conversation count without reading large message bodies', async () => {
    const bytes = zipSync(
      {
        'manifest.json': strToU8('{"export_format_version":3}'),
        'chat_sessions/source.json': strToU8(
          JSON.stringify(session('source', [message(1, null, 'USER', 'x'.repeat(2 * 1024 ** 2))]))
        ),
      },
      { level: 0 }
    )
    let read = 0
    const count = await inspectDeepSeekArchive({
      size: bytes.length,
      readBytes: async (offset, length) => {
        read += length
        return bytes.slice(offset, offset + length)
      },
    })
    expect(count).toBe(1)
    expect(read).toBeLessThan(256 * 1024)
  })
  it('rejects unsupported formats before writing temporary conversation files', async () => {
    const target = host()
    let writes = 0
    const createFile = target.value.workspace.createFile.bind(target.value.workspace)
    target.value.workspace.createFile = async (name) => {
      writes++
      return createFile(name)
    }
    const source = new Blob([
      Uint8Array.from(
        zipSync({
          'chat_sessions/source.json': strToU8(JSON.stringify(session())),
          'manifest.json': strToU8('{"export_format_version":2}'),
        })
      ),
    ])
    const result = await importDeepSeekArchive({ ...options, source, host: target.value })
    expect(result.error).toContain('Unsupported DeepSeek export')
    expect(writes).toBe(0)
  })
  it('reports extracted bytes and files before preparing and importing conversations', async () => {
    const target = host()
    const progress: DeepSeekImportProgress[] = []
    const result = await importDeepSeekArchive({
      ...options,
      source: archive({ source: session() }, { 'chat_sessions/source_files/extra.bin': new Uint8Array(300000) }),
      host: target.value,
      onProgress: (value) => progress.push(value),
    })
    expect(result.importedSessions).toBe(1)
    expect(progress).toContainEqual(
      expect.objectContaining({ phase: 'reading', extractedFiles: 2, extractedBytes: expect.any(Number) })
    )
    expect(progress).toContainEqual(expect.objectContaining({ phase: 'preparing', total: 1 }))
    expect(progress.at(-1)).toMatchObject({ phase: 'cleaning', importedSessions: 1 })
  })
  it('preserves ordinary text, reasoning, sources and images with current creation time and fallback identity', async () => {
    const fixture = session()
    fixture.messages[0].fragments = [
      { type: 'REQUEST', content: 'Original **question**' },
      {
        type: 'FILE',
        files: [
          {
            id: 'image',
            file_name: 'image.png',
            file_size: 16,
            is_image: true,
            export_path: 'chat_sessions/source_files/image.png',
          },
        ],
      },
    ] as (typeof fixture.messages)[0]['fragments']
    fixture.messages[1].fragments = [
      { type: 'THINK', content: 'Reasoning', elapsed_secs: 1.5 },
      { type: 'RESPONSE', content: '```mermaid\ngraph TD\nA-->B\n```\n\\(x^2\\)' },
      { type: 'TOOL_SEARCH', results: [{ title: 'Source', url: 'https://example.com', snippet: 'Summary' }] },
    ] as (typeof fixture.messages)[1]['fragments']
    const source = archive(
      { source: fixture },
      { 'chat_sessions/source_files/image.png': Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10) }
    )
    expect(await inspectDeepSeekArchive(source)).toBe(1)
    const target = host(),
      before = Date.now()
    const result = await importDeepSeekArchive({ ...options, source, host: target.value })
    expect(result).toMatchObject({ importedSessions: 1, importedMessages: 2, importedImages: 1, issueCount: 0 })
    expect(target.metadata[0].createdAt).toBeGreaterThanOrEqual(before)
    const stored = []
    for await (const row of target.rows.iterateRows({ sessionId: result.firstSessionId! })) stored.push(row)
    const messages = stored.flatMap((row) => (row.kind === 'message' ? [row.message.message] : []))
    expect(messages[0].timestamp).toBe(Date.parse(at))
    expect(messages[1]).not.toHaveProperty('aiProvider')
    expect(messages[1].contentParts[0]).toMatchObject({ type: 'reasoning', duration: 1500 })
    expect(messages[1].contentParts).toContainEqual(
      expect.objectContaining({ type: 'info', values: expect.objectContaining({ kind: 'deepseek-sources' }) })
    )
    expect(target.images.size).toBe(1)
  })
  it('preserves both first-prompt versions, nested replies and the selected older path', async () => {
    const input = session(
      'branches',
      [
        message(1, null),
        message(2, 1, 'ASSISTANT'),
        message(4, null),
        message(5, 4, 'ASSISTANT'),
        message(8, 4, 'ASSISTANT'),
        message(9, 5),
        message(10, 9, 'ASSISTANT'),
      ],
      10
    )
    const target = host(),
      result = await importDeepSeekArchive({ ...options, source: archive({ branches: input }), host: target.value })
    expect(result).toMatchObject({ importedSessions: 1, importedMessages: 7, skippedSessions: 0, issueCount: 0 })
    const rows = []
    for await (const row of target.rows.iterateRows({ sessionId: result.firstSessionId! }))
      if (row.kind === 'message') rows.push(row.message)
    expect(rows).toHaveLength(8)
    const root = rows.find((row) => row.message.role === 'system')!
    expect(root.fork).toMatchObject({ count: 2, position: 1 })
    expect(rows.find((row) => row.messageId.endsWith(':4'))?.fork).toMatchObject({ count: 2, position: 0 })
    expect(rows.find((row) => row.messageId.endsWith(':4'))?.activeChildId).toBe(`${result.firstSessionId}:5`)
    expect(rows.find((row) => row.messageId.endsWith(':8'))).toBeDefined()
  })
  it('skips a broken conversation and continues with valid conversations', async () => {
    const target = host()
    const result = await importDeepSeekArchive({
      ...options,
      source: archive({ bad: '{broken', good: session('good') }),
      host: target.value,
    })
    expect(result).toMatchObject({ importedSessions: 1, skippedSessions: 1, processed: 2 })
    expect(target.metadata[0].name).toBe('good')
  })
  it('keeps committed conversations when cancelled', async () => {
    const target = host(),
      controller = new AbortController()
    const result = await importDeepSeekArchive({
      ...options,
      source: archive({ a: session('a'), b: session('b') }),
      host: target.value,
      signal: controller.signal,
      onProgress: (progress) => {
        if (progress.processed === 1) controller.abort()
      },
    })
    expect(result).toMatchObject({ cancelled: true, importedSessions: 1, importedMessages: 2 })
    expect(result.importedConversations).toEqual([{ id: result.firstSessionId, name: 'a' }])
    expect(await target.rows.readExportCommit(result.firstSessionId!)).not.toBeNull()
    expect(target.metadata).toHaveLength(1)
  })
  it('commits small conversations together in shared native batches', async () => {
    const target = host()
    const sessions = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`s${index}`, session(`s${index}`)]))
    const result = await importDeepSeekArchive({ ...options, source: archive(sessions), host: target.value })
    expect(result).toMatchObject({ importedSessions: 20, skippedSessions: 0, issueCount: 0 })
    expect(result.importedConversations.map((item) => item.name)).toEqual(Object.keys(sessions))
    expect(target.db.batchCount).toBe(2)
    expect(target.metadataWrites.count).toBe(2)
    for (const meta of target.metadata) expect(await target.rows.readExportCommit(meta.id)).not.toBeNull()
  })
  it('waits for storage when shared batch commits fall behind conversion', async () => {
    const target = host()
    const executeBatch = target.db.executeBatch.bind(target.db)
    let outstanding = 0,
      peak = 0
    target.db.executeBatch = async (statements, batchOptions) => {
      const list = [...statements]
      peak = Math.max(peak, ++outstanding)
      try {
        await new Promise((resolve) => setTimeout(resolve, 20))
        return await executeBatch(list, batchOptions)
      } finally {
        outstanding--
      }
    }
    const sessions = Object.fromEntries(Array.from({ length: 100 }, (_, index) => [`s${index}`, session(`s${index}`)]))
    const result = await importDeepSeekArchive({ ...options, source: archive(sessions), host: target.value })
    expect(result).toMatchObject({ importedSessions: 100, skippedSessions: 0 })
    expect(peak).toBeLessThanOrEqual(2)
  })
  it('reports every conversation of a failed batch as skipped and lists none of them', async () => {
    const target = host()
    const executeBatch = target.db.executeBatch.bind(target.db)
    target.db.executeBatch = async (statements, batchOptions) => {
      const list = [...statements]
      if (list.some((statement) => statement.sql.startsWith('INSERT INTO session_row_heads')))
        throw new Error('disk full')
      return executeBatch(list, batchOptions)
    }
    const result = await importDeepSeekArchive({
      ...options,
      source: archive({ a: session('a'), b: session('b') }),
      host: target.value,
    })
    expect(result).toMatchObject({ importedSessions: 0, skippedSessions: 2, processed: 2 })
    expect(result.issues.map((item) => item.code)).toEqual(['skipped-session', 'skipped-session'])
    expect(target.metadata).toHaveLength(0)
  })
  it('extracts only conversation files and image attachments', async () => {
    const target = host()
    const written: string[] = []
    const createFile = target.value.workspace.createFile.bind(target.value.workspace)
    target.value.workspace.createFile = async (name) => {
      written.push(name)
      return createFile(name)
    }
    const fixture = session()
    fixture.messages[0].fragments = [
      { type: 'REQUEST', content: 'See image' },
      {
        type: 'FILE',
        files: [
          {
            id: 'image',
            file_name: 'image.png',
            file_size: 8,
            is_image: true,
            export_path: 'chat_sessions/source_files/image.png',
          },
        ],
      },
    ] as (typeof fixture.messages)[0]['fragments']
    const result = await importDeepSeekArchive({
      ...options,
      source: archive(
        { source: fixture },
        {
          'chat_sessions/source_files/image.png': Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
          'chat_sessions/source_files/notes_text': strToU8('plain text attachment'),
          'chat_sessions/other/readme.txt': strToU8('unused'),
        }
      ),
      host: target.value,
    })
    expect(result).toMatchObject({ importedSessions: 1, importedImages: 1 })
    expect(written).toHaveLength(2)
  })
  it('skips the archive scan when the caller already inspected the source', async () => {
    const source = archive({ source: session() })
    let reads = 0
    const counted = {
      size: source.size,
      readBytes: async (offset: number, length: number) => {
        reads++
        return new Uint8Array(await source.slice(offset, offset + length).arrayBuffer())
      },
    }
    await importDeepSeekArchive({ ...options, source: counted, host: host().value })
    const full = reads
    reads = 0
    const result = await importDeepSeekArchive({ ...options, source: counted, host: host().value, total: 1 })
    expect(result).toMatchObject({ total: 1, importedSessions: 1 })
    expect(reads).toBeLessThan(full)
  })
  it('creates independent local identities when importing the same source twice', async () => {
    const target = host(),
      source = archive({ source: session() })
    const first = await importDeepSeekArchive({ ...options, source, host: target.value })
    const second = await importDeepSeekArchive({
      ...options,
      source,
      host: { ...target.value, workspace: workspace() },
    })
    expect(first.firstSessionId).not.toBe(second.firstSessionId)
    expect(target.metadata).toHaveLength(2)
  })
  it('retains the descendants of failed replies and does not replay hints as normal answers', async () => {
    const input = session('errors', [
      message(1, null),
      { ...message(2, 1, 'ASSISTANT', 'Limit notice'), status: 'CONTEXT_LENGTH_EXCEEDED' },
      message(4, 2),
      message(5, 4, 'ASSISTANT'),
    ])
    const converted = await convertDeepSeekSession(input, {
      sessionId: 'local',
      importedAt: Date.now(),
      issue: () => {},
      resolveImage: async () => null,
      failureLabel: 'Failed',
    })
    expect(converted.rows).toHaveLength(4)
    expect(converted.rows[1].message.error).toBe('Limit notice')
    expect(converted.rows[2].parentMessageId).toBe('local:2')
  })
})
