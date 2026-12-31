import fs from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

const { testDir, ipcHandlers, mockValidateEmbeddingModel, mockOpenPath, mockShowItemInFolder } = vi.hoisted(() => {
  const os = require('node:os') as typeof import('node:os')
  const path = require('node:path') as typeof import('node:path')
  return {
    testDir: path.join(os.tmpdir(), `chatbox-kb-ipc-handlers-test-${process.pid}-${Date.now()}`),
    ipcHandlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
    mockValidateEmbeddingModel: vi.fn(),
    mockOpenPath: vi.fn(async () => ''),
    mockShowItemInFolder: vi.fn(),
  }
})

vi.mock('electron', () => ({
  app: {
    getPath: () => testDir,
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => Promise<unknown>) => {
      ipcHandlers.set(channel, handler)
    }),
  },
  shell: {
    openPath: mockOpenPath,
    showItemInFolder: mockShowItemInFolder,
  },
}))

vi.mock('../adapters/sentry', () => ({
  sentry: {
    captureException: vi.fn(),
    withScope: (callback: (scope: { setTag: () => void; setExtra: () => void }) => void) =>
      callback({ setTag: vi.fn(), setExtra: vi.fn() }),
  },
}))

vi.mock('../util', () => ({
  getLogger: () => ({
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  }),
}))

vi.mock('./model-providers', () => ({
  getEmbeddingProvider: vi.fn(),
  getRerankProvider: vi.fn(async () => null),
  createRerankProviderFromModelString: vi.fn(async () => null),
  getVisionProvider: vi.fn(async () => null),
  validateEmbeddingModel: mockValidateEmbeddingModel,
  resolveEffectiveEmbeddingModelString: (model?: string) => model || 'openai:text-embedding-3-small',
  resolveEffectiveRerankModelString: (model?: string) => (model ? model : undefined),
  clearKnowledgeBaseModelCache: vi.fn(),
}))

vi.mock('./parsers', () => ({
  getEffectiveParserConfig: vi.fn(() => ({ type: 'local' })),
  parseFileWithRouter: vi.fn(),
  MineruParser: vi.fn(),
  testMineruConnection: vi.fn(),
}))

let kbDb: typeof import('./db')
let registerKnowledgeBaseHandlers: typeof import('./ipc-handlers').registerKnowledgeBaseHandlers
let createVectorTable: typeof import('../vector-table').createVectorTable

beforeAll(async () => {
  fs.mkdirSync(testDir, { recursive: true })
  kbDb = await import('./db')
  await kbDb.initializeDatabase()
  ;({ registerKnowledgeBaseHandlers } = await import('./ipc-handlers'))
  ;({ createVectorTable } = await import('../vector-table'))
  registerKnowledgeBaseHandlers()
})

beforeEach(async () => {
  vi.clearAllMocks()
  mockValidateEmbeddingModel.mockResolvedValue(undefined)
  const db = kbDb.getDatabase()
  const tables = await db.execute({
    sql: `SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'kb_%' AND name NOT IN ('kb_file', 'kb_block') AND name NOT LIKE 'kb_block_fts%'`,
    args: [],
  })
  for (const row of tables.rows) {
    await db.execute(`DROP TABLE IF EXISTS ${String(row.name)}`)
  }
  if (kbDb.isFts5Available()) {
    await db.execute('DELETE FROM kb_block_fts')
  }
  await db.execute('DELETE FROM kb_block')
  await db.execute('DELETE FROM kb_file')
  await db.execute('DELETE FROM knowledge_base')
})

afterAll(() => {
  kbDb.getDatabase().close()
  fs.rmSync(testDir, { recursive: true, force: true })
})

describe('knowledge base ipc handlers', () => {
  test('kb:create rejects invalid embedding model without inserting a knowledge base row', async () => {
    mockValidateEmbeddingModel.mockRejectedValueOnce(new Error('Provider has no embedding endpoint'))
    const createHandler = ipcHandlers.get('kb:create')
    expect(createHandler).toBeDefined()

    await expect(
      createHandler?.(
        {},
        {
          name: 'Broken KB',
          embeddingModel: 'openai:not-an-embedding-model',
          rerankModel: '',
        }
      )
    ).rejects.toThrow('Provider has no embedding endpoint')

    const rows = (await kbDb.getDatabase().execute('SELECT * FROM knowledge_base')).rows
    expect(rows).toHaveLength(0)
  })

  test.each(['kb:file:list', 'kb:file:list-paginated'])(
    '%s returns the request ID with the error code',
    async (channel) => {
      const db = kbDb.getDatabase()
      const kb = await db.execute('INSERT INTO knowledge_base (name, embedding_model) VALUES (?, ?)', [
        'Request ID KB',
        'openai:text-embedding-3-small',
      ])
      const kbId = Number(kb.lastInsertRowid)
      await db.execute(
        'INSERT INTO kb_file (kb_id, filename, filepath, mime_type, status, error) VALUES (?, ?, ?, ?, ?, ?)',
        [
          kbId,
          'doc.pdf',
          '/tmp/doc.pdf',
          'application/pdf',
          'failed',
          '{"error":{"code":"token_quota_exhausted","request_id":"kb-request-123"}}',
        ]
      )
      const list = ipcHandlers.get(channel)

      expect(await list?.({}, kbId)).toEqual([
        expect.objectContaining({ error: 'token_quota_exhausted', errorRequestId: 'kb-request-123' }),
      ])
    }
  )

  test('kb:file:retry clears existing vectors and failed_stage before re-queuing', async () => {
    const createHandler = ipcHandlers.get('kb:create')
    const retryHandler = ipcHandlers.get('kb:file:retry')
    const listHandler = ipcHandlers.get('kb:file:list')

    const created = (await createHandler?.(
      {},
      {
        name: 'Retry KB',
        embeddingModel: 'openai:text-embedding-3-small',
        rerankModel: '',
      }
    )) as { id: number }
    const kbId = Number(created.id)
    const db = kbDb.getDatabase()

    const fileResult = await db.execute({
      sql: 'INSERT INTO kb_file (kb_id, filename, filepath, mime_type, file_size, status, error, failed_stage, chunk_count, total_chunks) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      args: [kbId, 'doc.md', '/tmp/doc.md', 'text/markdown', 200, 'failed', 'Rate limit', 'embed', 2, 4],
    })
    const fileId = Number(fileResult.lastInsertRowid)

    await createVectorTable(db, `kb_${kbId}`, 3)
    await kbDb.getVectorStore().upsert({
      indexName: `kb_${kbId}`,
      ids: [`${fileId}_0`, `${fileId}_1`],
      vectors: [
        [1, 0, 0],
        [0, 1, 0],
      ],
      metadata: [
        { fileId, chunkIndex: 0, text: 'a' },
        { fileId, chunkIndex: 1, text: 'b' },
      ],
    })

    const listedBefore = (await listHandler?.({}, kbId)) as Array<{ id: number; failed_stage?: string }>
    expect(listedBefore[0]?.failed_stage).toBe('embed')

    await retryHandler?.({}, fileId, false)

    const vectorCount = Number(
      (
        await db.execute({
          sql: `SELECT COUNT(*) AS count FROM kb_${kbId} WHERE json_extract(metadata, '$.fileId') = ?`,
          args: [fileId],
        })
      ).rows[0]?.count ?? 0
    )
    expect(vectorCount).toBe(0)

    const updatedFile = (
      await db.execute({
        sql: 'SELECT status, error, failed_stage, chunk_count, total_chunks FROM kb_file WHERE id = ?',
        args: [fileId],
      })
    ).rows[0]
    expect(updatedFile).toMatchObject({
      status: 'pending',
      error: null,
      failed_stage: null,
      chunk_count: 0,
      total_chunks: 0,
    })
  })

  test('kb:file:get-metas reports proportional block progress for incomplete files and full block count for done files', async () => {
    const createHandler = ipcHandlers.get('kb:create')
    const getMetasHandler = ipcHandlers.get('kb:file:get-metas')
    const created = (await createHandler?.(
      {},
      {
        name: 'Meta KB',
        embeddingModel: 'openai:text-embedding-3-small',
        rerankModel: '',
      }
    )) as { id: number }
    const kbId = Number(created.id)
    const db = kbDb.getDatabase()
    const fileId = Number(
      (
        await db.execute({
          sql: 'INSERT INTO kb_file (kb_id, filename, filepath, mime_type, file_size, status, chunk_count, total_chunks) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          args: [kbId, 'spec.md', '/tmp/spec.md', 'text/markdown', 1000, 'processing', 0, 20],
        })
      ).lastInsertRowid
    )
    await kbDb.replaceFileBlocks(
      kbId,
      fileId,
      Array.from({ length: 10 }, (_, idx) => ({ blockIndex: idx, text: `block ${idx}` })),
      'spec.md'
    )

    const processingMetas = (await getMetasHandler?.({}, kbId, [fileId])) as Array<{
      chunkCount: number
      totalChunks: number
    }>
    expect(processingMetas[0]).toMatchObject({ chunkCount: 0, totalChunks: 10 })

    await db.execute({
      sql: 'UPDATE kb_file SET status = ?, chunk_count = 20 WHERE id = ?',
      args: ['done', fileId],
    })
    const doneMetas = (await getMetasHandler?.({}, kbId, [fileId])) as Array<{
      chunkCount: number
      totalChunks: number
    }>
    expect(doneMetas[0]).toMatchObject({ chunkCount: 10, totalChunks: 10 })
  })

  test('kb:file:open-source reveals script files in folder instead of executing them via shell.openPath', async () => {
    const createHandler = ipcHandlers.get('kb:create')
    const openSourceHandler = ipcHandlers.get('kb:file:open-source')
    const created = (await createHandler?.(
      {},
      {
        name: 'Safety KB',
        embeddingModel: 'openai:text-embedding-3-small',
        rerankModel: '',
      }
    )) as { id: number }
    const kbId = Number(created.id)
    const db = kbDb.getDatabase()

    const scriptPath = `${testDir}/run.sh`
    const docPath = `${testDir}/notes.md`
    fs.writeFileSync(scriptPath, '#!/bin/sh\necho hi\n', 'utf8')
    fs.writeFileSync(docPath, '# Notes\n', 'utf8')

    const scriptId = Number(
      (
        await db.execute({
          sql: 'INSERT INTO kb_file (kb_id, filename, filepath, mime_type, file_size, status) VALUES (?, ?, ?, ?, ?, ?)',
          args: [kbId, 'run.sh', scriptPath, 'text/plain', 20, 'done'],
        })
      ).lastInsertRowid
    )
    const docId = Number(
      (
        await db.execute({
          sql: 'INSERT INTO kb_file (kb_id, filename, filepath, mime_type, file_size, status) VALUES (?, ?, ?, ?, ?, ?)',
          args: [kbId, 'notes.md', docPath, 'text/markdown', 10, 'done'],
        })
      ).lastInsertRowid
    )

    mockOpenPath.mockClear()
    mockShowItemInFolder.mockClear()

    const scriptResult = await openSourceHandler?.({}, kbId, scriptId)
    expect(scriptResult).toEqual({ success: true })
    expect(mockShowItemInFolder).toHaveBeenCalledWith(scriptPath)
    expect(mockOpenPath).not.toHaveBeenCalled()

    const docResult = await openSourceHandler?.({}, kbId, docId)
    expect(docResult).toEqual({ success: true })
    expect(mockOpenPath).toHaveBeenCalledWith(docPath)
  })
})
