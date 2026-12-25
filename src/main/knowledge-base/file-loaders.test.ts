import fs from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { ChatboxAIAPIError } from '../../shared/models/errors'

const {
  testDir,
  mockEmbedMany,
  mockParseFileWithRouter,
  mockGetEmbeddingProvider,
  mockGetRerankProvider,
  mockCreateRerankProviderFromModelString,
  mockRerank,
} = vi.hoisted(() => {
  const os = require('node:os') as typeof import('node:os')
  const path = require('node:path') as typeof import('node:path')
  return {
    testDir: path.join(os.tmpdir(), `chatbox-kb-file-loaders-test-${process.pid}-${Date.now()}`),
    mockEmbedMany: vi.fn(),
    mockParseFileWithRouter: vi.fn(),
    mockGetEmbeddingProvider: vi.fn(),
    mockGetRerankProvider: vi.fn(),
    mockCreateRerankProviderFromModelString: vi.fn(),
    mockRerank: vi.fn(),
  }
})

vi.mock('electron', () => ({
  app: {
    getPath: () => testDir,
  },
  ipcMain: {
    handle: vi.fn(),
  },
}))

vi.mock('ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ai')>()
  return {
    ...actual,
    embedMany: mockEmbedMany,
  }
})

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
  getEmbeddingProvider: mockGetEmbeddingProvider,
  createEmbeddingProviderFromModelString: mockGetEmbeddingProvider,
  getRerankProvider: mockGetRerankProvider,
  createRerankProviderFromModelString: mockCreateRerankProviderFromModelString,
  getVisionProvider: vi.fn(async () => null),
  resolveEffectiveEmbeddingModelString: (model?: string) => model || 'openai:text-embedding-3-small',
  resolveEffectiveRerankModelString: (model?: string) => (model ? model : undefined),
  clearKnowledgeBaseModelCache: vi.fn(),
}))

vi.mock('../../shared/models/rerank', () => ({
  rerank: mockRerank,
}))

vi.mock('./remote-file-parser', () => ({ parseFileRemotely: vi.fn() }))

vi.mock('./parsers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./parsers')>()),
  parseFileWithRouter: mockParseFileWithRouter,
}))

let kbDb: typeof import('./db')
let fileLoaders: typeof import('./file-loaders')

function buildLargeContent(paragraphCount: number): string {
  return Array.from(
    { length: paragraphCount },
    (_, index) => `Section ${index + 1}: ${'knowledge base chunk content '.repeat(35)}`
  ).join('\n\n')
}

async function createTestKbAndFile(filename = 'guide.md'): Promise<{ kbId: number; fileId: number }> {
  const db = kbDb.getDatabase()
  const kbResult = await db.execute({
    sql: 'INSERT INTO knowledge_base (name, embedding_model) VALUES (?, ?)',
    args: ['Test KB', 'openai:text-embedding-3-small'],
  })
  const kbId = Number(kbResult.lastInsertRowid)
  const fileResult = await db.execute({
    sql: 'INSERT INTO kb_file (kb_id, filename, filepath, mime_type, file_size) VALUES (?, ?, ?, ?, ?)',
    args: [kbId, filename, `/tmp/${filename}`, 'text/markdown', 1024],
  })
  const fileId = Number(fileResult.lastInsertRowid)
  return { kbId, fileId }
}

beforeAll(async () => {
  fs.mkdirSync(testDir, { recursive: true })
  kbDb = await import('./db')
  await kbDb.initializeDatabase()
  fileLoaders = await import('./file-loaders')
})

beforeEach(async () => {
  vi.clearAllMocks()
  mockGetEmbeddingProvider.mockResolvedValue({ modelId: 'test-embed' })
  mockGetRerankProvider.mockResolvedValue(null)
  mockCreateRerankProviderFromModelString.mockResolvedValue(null)
  mockRerank.mockImplementation(
    async (results: Array<{ id: string; score: number; metadata: Record<string, unknown> }>) =>
      results.map((result, idx) => ({ result, score: 1 - idx * 0.05 }))
  )
  const db = kbDb.getDatabase()
  const tables = await db.execute({
    sql: `SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'kb_%' AND name NOT IN ('kb_file', 'kb_block', 'kb_meta') AND name NOT LIKE 'kb_block_fts%'`,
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

describe('knowledge base file processing regressions', () => {
  test('records the cloud parser, server error, and request ID when a retry fails', async () => {
    const { fileId } = await createTestKbAndFile('protected.pdf')
    const db = kbDb.getDatabase()
    mockParseFileWithRouter.mockRejectedValueOnce(new Error('pdf_password_protected'))
    await fileLoaders.processPendingFiles()

    await db.execute('UPDATE kb_file SET status = ?, use_remote_parsing = 1 WHERE id = ?', ['pending', fileId])
    mockParseFileWithRouter.mockRejectedValueOnce(
      ChatboxAIAPIError.fromCodeName(
        '{"error":{"code":"system_error","status":500,"title":"Server Error","detail":"Server error. Try again later."}}',
        'system_error',
        'kb-request-123'
      )
    )
    await fileLoaders.processPendingFiles()

    const { rows } = await db.execute(
      'SELECT status, failed_stage, parser_type, parsed_remotely, error FROM kb_file WHERE id = ?',
      [fileId]
    )
    expect(rows[0]).toMatchObject({
      status: 'failed',
      failed_stage: 'parse',
      parser_type: 'chatbox-ai',
      parsed_remotely: 1,
      error: '{"error":{"code":"system_error","request_id":"kb-request-123"}}',
    })
  })

  test('records local parsing for a text file with cloud parsing configured', async () => {
    const { fileId, kbId } = await createTestKbAndFile('notes.txt')
    const db = kbDb.getDatabase()
    await db.execute('UPDATE knowledge_base SET document_parser = ? WHERE id = ?', ['{"type":"chatbox-ai"}', kbId])
    mockParseFileWithRouter.mockRejectedValueOnce(new Error('File is unreadable'))
    await fileLoaders.processPendingFiles()

    const { rows } = await db.execute('SELECT status, parser_type, parsed_remotely FROM kb_file WHERE id = ?', [fileId])
    expect(rows[0]).toMatchObject({
      status: 'failed',
      parser_type: 'local',
      parsed_remotely: 0,
    })
  })

  test('records failed_stage as parse when parsing fails and embed when embedding fails', async () => {
    const { fileId: parseFailFileId } = await createTestKbAndFile('broken.pdf')
    mockParseFileWithRouter.mockRejectedValueOnce(new Error('PDF corrupt'))

    await fileLoaders.processPendingFiles()

    const db = kbDb.getDatabase()
    const parseRow = (
      await db.execute({ sql: 'SELECT status, failed_stage FROM kb_file WHERE id = ?', args: [parseFailFileId] })
    ).rows[0]
    expect(parseRow.status).toBe('failed')
    expect(parseRow.failed_stage).toBe('parse')

    const { fileId: embedFailFileId } = await createTestKbAndFile('embed-fail.md')
    mockParseFileWithRouter.mockResolvedValueOnce({
      content: 'Short markdown document for testing.',
      parserUsed: 'local',
    })
    mockEmbedMany.mockRejectedValueOnce(new Error('Provider does not support embeddings'))

    await fileLoaders.processPendingFiles()

    const embedRow = (
      await db.execute({ sql: 'SELECT status, failed_stage FROM kb_file WHERE id = ?', args: [embedFailFileId] })
    ).rows[0]
    expect(embedRow.status).toBe('failed')
    expect(embedRow.failed_stage).toBe('embed')
  })

  test('does not leave duplicate vectors when a failed file is retried from scratch', async () => {
    const { kbId, fileId } = await createTestKbAndFile('multi-batch.md')
    const content = buildLargeContent(65)
    mockParseFileWithRouter.mockResolvedValue({ content, parserUsed: 'local' })

    let callIndex = 0
    mockEmbedMany.mockImplementation(async ({ values }: { values: string[] }) => {
      callIndex += 1
      if (callIndex === 3) {
        throw new Error('Transient embedding API failure on batch 2')
      }
      return {
        embeddings: values.map(() => [0.1, 0.2, 0.3]),
      }
    })

    await fileLoaders.processPendingFiles()

    const db = kbDb.getDatabase()
    const failedRow = (
      await db.execute({ sql: 'SELECT status, chunk_count, total_chunks FROM kb_file WHERE id = ?', args: [fileId] })
    ).rows[0]
    expect(failedRow.status).toBe('failed')
    const totalChunks = Number(failedRow.total_chunks)
    expect(totalChunks).toBeGreaterThan(50)
    expect(Number(failedRow.chunk_count)).toBe(50)
    expect(mockParseFileWithRouter).toHaveBeenCalledTimes(1)

    await db.execute({
      sql: 'UPDATE kb_file SET status = ?, error = NULL, chunk_count = 0, total_chunks = 0, processing_started_at = NULL WHERE id = ?',
      args: ['pending', fileId],
    })

    mockEmbedMany.mockImplementation(({ values }: { values: string[] }) =>
      Promise.resolve({
        embeddings: values.map(() => [0.1, 0.2, 0.3]),
      })
    )

    await fileLoaders.processPendingFiles()

    const doneRow = (
      await db.execute({ sql: 'SELECT status, chunk_count, total_chunks FROM kb_file WHERE id = ?', args: [fileId] })
    ).rows[0]
    expect(doneRow.status).toBe('done')
    expect(mockParseFileWithRouter).toHaveBeenCalledTimes(1)

    const vectorCountRow = (
      await db.execute({
        sql: `SELECT COUNT(*) AS count FROM kb_${kbId} WHERE json_extract(metadata, '$.fileId') = ?`,
        args: [fileId],
      })
    ).rows[0]
    expect(Number(vectorCountRow.count)).toBe(totalChunks)
  })

  test('stops processing and removes partial vectors when a file is deleted mid-processing', async () => {
    const { kbId, fileId } = await createTestKbAndFile('deleted-midway.md')
    const content = buildLargeContent(65)
    mockParseFileWithRouter.mockResolvedValue({ content, parserUsed: 'local' })

    const db = kbDb.getDatabase()
    let callIndex = 0
    mockEmbedMany.mockImplementation(async ({ values }: { values: string[] }) => {
      callIndex += 1
      if (callIndex === 2) {
        setTimeout(() => {
          void db.execute({ sql: 'DELETE FROM kb_file WHERE id = ?', args: [fileId] })
        }, 0)
      }
      return {
        embeddings: values.map(() => [0.4, 0.5, 0.6]),
      }
    })

    await fileLoaders.processPendingFiles()

    const remainingVectors = (
      await db.execute({
        sql: `SELECT COUNT(*) AS count FROM kb_${kbId} WHERE json_extract(metadata, '$.fileId') = ?`,
        args: [fileId],
      })
    ).rows[0]
    expect(Number(remainingVectors.count)).toBe(0)
  })

  test('stores parent blocks in kb_block with section paths and page bounds and hydrates read/search from kb_block', async () => {
    const { kbId, fileId } = await createTestKbAndFile('manual.pdf')
    const content = [
      '==== Page 1 ====',
      '# Manual',
      '',
      '## Policy',
      '',
      'Policy detail text for parent block hydration. '.repeat(25),
    ].join('\n')
    mockParseFileWithRouter.mockResolvedValue({ content, parserUsed: 'local' })
    mockEmbedMany.mockImplementation(({ values }: { values: string[] }) =>
      Promise.resolve({
        embeddings: values.map(() => [1, 0, 0]),
      })
    )

    await fileLoaders.processPendingFiles()

    const db = kbDb.getDatabase()
    const fileRow = (
      await db.execute({ sql: 'SELECT status, index_version FROM kb_file WHERE id = ?', args: [fileId] })
    ).rows[0]
    expect(fileRow).toMatchObject({ status: 'done', index_version: 2 })

    const blocks = await kbDb.listFileBlocks(fileId)
    expect(blocks.length).toBeGreaterThanOrEqual(1)
    expect(blocks[0].sectionPath).toBe('Manual')
    expect(blocks[0].pageStart).toBe(1)

    const read = await fileLoaders.readChunks(kbId, [{ fileId, chunkIndex: 0 }])
    expect(read).toHaveLength(1)
    expect(read[0].text).toBe(blocks[0].text)
    expect(read[0].pageStart).toBe(1)

    const hits = await fileLoaders.searchKnowledgeBase(kbId, 'Policy detail')
    expect(hits.length).toBe(blocks.length)
    expect(hits[0].text).toBe(blocks[0].text)
  })

  test('backfillLegacyBlocks restores kb_block from legacy vector tables and removes orphan blocks', async () => {
    const { kbId, fileId } = await createTestKbAndFile('legacy.txt')
    const db = kbDb.getDatabase()
    await db.execute({
      sql: 'UPDATE kb_file SET status = ?, chunk_count = 2, total_chunks = 2, index_version = 1 WHERE id = ?',
      args: ['done', fileId],
    })
    await db.execute({
      sql: 'INSERT INTO kb_block (kb_id, file_id, block_index, text) VALUES (?, ?, ?, ?)',
      args: [kbId, 999999, 0, 'orphan block'],
    })

    const { createVectorTable } = await import('../vector-table')
    await createVectorTable(db, `kb_${kbId}`, 3)
    await kbDb.getVectorStore().upsert({
      indexName: `kb_${kbId}`,
      ids: ['legacy_0', 'legacy_1', 'legacy_dup'],
      vectors: [
        [1, 0, 0],
        [0, 1, 0],
        [0.5, 0.5, 0],
      ],
      metadata: [
        { fileId, filename: 'legacy.txt', chunkIndex: 0, text: 'Legacy chunk zero' },
        { fileId, filename: 'legacy.txt', chunkIndex: 1, text: 'Legacy chunk one' },
        { fileId, filename: 'legacy.txt', chunkIndex: 0, text: 'Duplicate chunk zero' },
      ],
    })

    const result = await kbDb.backfillLegacyBlocks()
    expect(result).toEqual({ backfilledFiles: 1, removedOrphanBlocks: 1 })

    const restored = await kbDb.listFileBlocks(fileId)
    expect(restored.map((block) => ({ index: block.blockIndex, text: block.text }))).toEqual([
      { index: 0, text: 'Legacy chunk zero' },
      { index: 1, text: 'Legacy chunk one' },
    ])
  })

  test('serializes concurrent withTransaction and replaceFileBlocks without nested transaction errors', async () => {
    const { kbId, fileId } = await createTestKbAndFile('concurrent.md')

    await Promise.all([
      kbDb.withTransaction(async () => {
        await new Promise((resolve) => setTimeout(resolve, 15))
        await kbDb.getDatabase().execute({
          sql: 'UPDATE kb_file SET chunk_count = 1 WHERE id = ?',
          args: [fileId],
        })
      }),
      kbDb.replaceFileBlocks(kbId, fileId, [{ blockIndex: 0, text: 'Concurrent block write' }], 'concurrent.md'),
    ])

    const blocks = await kbDb.listFileBlocks(fileId)
    expect(blocks).toHaveLength(1)
    expect(blocks[0].text).toBe('Concurrent block write')
  })

  test('resuming a legacy v1 paused file without kb_block clears old vectors and restarts cleanly in v2', async () => {
    const { kbId, fileId } = await createTestKbAndFile('paused-v1.md')
    const db = kbDb.getDatabase()
    await db.execute({
      sql: 'UPDATE kb_file SET status = ?, chunk_count = 2, total_chunks = 4, index_version = 1 WHERE id = ?',
      args: ['pending', fileId],
    })
    const { createVectorTable } = await import('../vector-table')
    await createVectorTable(db, `kb_${kbId}`, 3)
    await kbDb.getVectorStore().upsert({
      indexName: `kb_${kbId}`,
      ids: [`${fileId}_0`, `${fileId}_1`],
      vectors: [
        [1, 0, 0],
        [0, 1, 0],
      ],
      metadata: [
        { fileId, filename: 'paused-v1.md', chunkIndex: 0, text: 'old v1 chunk 0' },
        { fileId, filename: 'paused-v1.md', chunkIndex: 1, text: 'old v1 chunk 1' },
      ],
    })

    mockParseFileWithRouter.mockResolvedValue({
      content: '# Fresh V2\n\nBrand new v2 content.',
      parserUsed: 'local',
    })
    mockEmbedMany.mockImplementation(async ({ values }: { values: string[] }) => ({
      embeddings: values.map(() => [0.5, 0.5, 0]),
    }))

    await fileLoaders.processPendingFiles()

    const fileRow = (
      await db.execute({
        sql: 'SELECT status, index_version, chunk_count, total_chunks FROM kb_file WHERE id = ?',
        args: [fileId],
      })
    ).rows[0]
    expect(fileRow).toMatchObject({ status: 'done', index_version: 2, chunk_count: 1, total_chunks: 1 })
    const vecCount = Number(
      (
        await db.execute({
          sql: `SELECT COUNT(*) AS count FROM kb_${kbId} WHERE json_extract(metadata, '$.fileId') = ?`,
          args: [fileId],
        })
      ).rows[0]?.count ?? 0
    )
    expect(vecCount).toBe(1)
  })

  test('hybrid search fuses vector and FTS5 BM25 hits, supports Chinese terms and error codes, and degrades cleanly when embedding fails', async () => {
    const { kbId, fileId } = await createTestKbAndFile('troubleshoot.md')
    const db = kbDb.getDatabase()
    await db.execute({
      sql: 'UPDATE kb_file SET status = ?, index_version = 2 WHERE id = ?',
      args: ['done', fileId],
    })
    await kbDb.replaceFileBlocks(
      kbId,
      fileId,
      [
        {
          blockIndex: 0,
          sectionPath: '网络故障 > 错误码',
          pageStart: 2,
          pageEnd: 2,
          text: '当客户端返回 ERR_TIMEOUT_408 时，请检查代理与上游超时配置。',
        },
        {
          blockIndex: 1,
          sectionPath: '安装指南',
          pageStart: 5,
          pageEnd: 6,
          text: '普通安装说明文本，不包含任何错误码信息。',
        },
      ],
      'troubleshoot.md'
    )

    const { createVectorTable } = await import('../vector-table')
    await createVectorTable(db, `kb_${kbId}`, 3)
    await kbDb.getVectorStore().upsert({
      indexName: `kb_${kbId}`,
      ids: [`${fileId}_0`, `${fileId}_1`],
      vectors: [
        [0.9, 0.1, 0],
        [0.1, 0.9, 0],
      ],
      metadata: [
        {
          fileId,
          filename: 'troubleshoot.md',
          mimeType: 'text/markdown',
          chunkIndex: 0,
          text: 'ERR_TIMEOUT_408 代理超时',
        },
        { fileId, filename: 'troubleshoot.md', mimeType: 'text/markdown', chunkIndex: 1, text: '普通安装说明' },
      ],
    })

    mockEmbedMany.mockResolvedValueOnce({ embeddings: [[0.9, 0.1, 0]] })
    const hybrid = await fileLoaders.searchKnowledgeBases([kbId], 'ERR_TIMEOUT_408 代理')
    expect(hybrid.degradedToKeyword).toBeUndefined()
    expect(hybrid.results[0]).toMatchObject({
      fileId,
      chunkIndex: 0,
      matchSource: 'hybrid',
      sectionPath: '网络故障 > 错误码',
      pageStart: 2,
    })

    mockEmbedMany.mockRejectedValueOnce(new Error('Embedding service offline'))
    const degraded = await fileLoaders.searchKnowledgeBases([kbId], '代理超时')
    expect(degraded.degradedToKeyword).toBe(true)
    expect(degraded.results).toHaveLength(1)
    expect(degraded.results[0]).toMatchObject({
      fileId,
      chunkIndex: 0,
      matchSource: 'keyword',
    })

    const outline = await kbDb.getFileOutline(kbId, fileId)
    expect(outline).toEqual({
      kbId,
      fileId,
      filename: 'troubleshoot.md',
      totalBlocks: 2,
      sections: [
        { sectionPath: '网络故障 > 错误码', startBlock: 0, endBlock: 0, pageStart: 2, pageEnd: 2 },
        { sectionPath: '安装指南', startBlock: 1, endBlock: 1, pageStart: 5, pageEnd: 6 },
      ],
    })
  })

  test('multi-KB search skips rerank when KBs have different rerank configs and runs rerank only when all share the same model', async () => {
    const db = kbDb.getDatabase()
    const kbARes = await db.execute({
      sql: 'INSERT INTO knowledge_base (name, embedding_model, rerank_model) VALUES (?, ?, ?)',
      args: ['Local KB', 'openai:text-embedding-3-small', ''],
    })
    const kbBRes = await db.execute({
      sql: 'INSERT INTO knowledge_base (name, embedding_model, rerank_model) VALUES (?, ?, ?)',
      args: ['Cloud KB', 'openai:text-embedding-3-small', 'cohere:rerank-v3'],
    })
    const kbA = Number(kbARes.lastInsertRowid)
    const kbB = Number(kbBRes.lastInsertRowid)

    const fileA = Number(
      (
        await db.execute({
          sql: 'INSERT INTO kb_file (kb_id, filename, filepath, mime_type, file_size, status) VALUES (?, ?, ?, ?, ?, ?)',
          args: [kbA, 'local.md', '/tmp/local.md', 'text/markdown', 100, 'done'],
        })
      ).lastInsertRowid
    )
    const fileB = Number(
      (
        await db.execute({
          sql: 'INSERT INTO kb_file (kb_id, filename, filepath, mime_type, file_size, status) VALUES (?, ?, ?, ?, ?, ?)',
          args: [kbB, 'cloud.md', '/tmp/cloud.md', 'text/markdown', 100, 'done'],
        })
      ).lastInsertRowid
    )

    await kbDb.replaceFileBlocks(kbA, fileA, [{ blockIndex: 0, text: 'Alpha release checklist' }], 'local.md')
    await kbDb.replaceFileBlocks(kbB, fileB, [{ blockIndex: 0, text: 'Alpha release announcement' }], 'cloud.md')

    mockCreateRerankProviderFromModelString.mockResolvedValue({ modelId: 'cohere:rerank-v3' })
    const mixed = await fileLoaders.searchKnowledgeBases([kbA, kbB], 'Alpha release', { mode: 'keyword' })
    expect(mixed.results).toHaveLength(2)
    expect(mockRerank).not.toHaveBeenCalled()

    await db.execute({
      sql: 'UPDATE knowledge_base SET rerank_model = ? WHERE id = ?',
      args: ['cohere:rerank-v3', kbA],
    })
    const uniform = await fileLoaders.searchKnowledgeBases([kbA, kbB], 'Alpha release', { mode: 'keyword' })
    expect(uniform.results).toHaveLength(2)
    expect(mockRerank).toHaveBeenCalledTimes(1)
  })

  test('empty fileIds filter returns empty and deleted files are never resurrected from stray vector rows', async () => {
    const { kbId, fileId } = await createTestKbAndFile('ghost.md')
    const db = kbDb.getDatabase()
    const { createVectorTable } = await import('../vector-table')
    await createVectorTable(db, `kb_${kbId}`, 3)
    await kbDb.getVectorStore().upsert({
      indexName: `kb_${kbId}`,
      ids: [`${fileId}_0`],
      vectors: [[1, 0, 0]],
      metadata: [{ fileId, filename: 'ghost.md', mimeType: 'text/markdown', chunkIndex: 0, text: 'secret ghost text' }],
    })

    const emptyFilter = await fileLoaders.searchKnowledgeBases([kbId], 'ghost', { fileIds: [] })
    expect(emptyFilter.results).toEqual([])

    await db.execute({ sql: 'DELETE FROM kb_file WHERE id = ?', args: [fileId] })
    mockEmbedMany.mockResolvedValueOnce({ embeddings: [[1, 0, 0]] })
    const afterDelete = await fileLoaders.searchKnowledgeBases([kbId], 'ghost', { mode: 'semantic' })
    expect(afterDelete.results).toEqual([])
  })

  test('FTS5 hybrid tokenizer matches Chinese substrings, versions, C++, and auto-rebuilds on version change', async () => {
    const { kbId, fileId } = await createTestKbAndFile('release-notes.md')
    const db = kbDb.getDatabase()
    await db.execute({
      sql: 'UPDATE kb_file SET status = ?, chunk_count = 2, total_chunks = 2 WHERE id = ?',
      args: ['done', fileId],
    })
    await kbDb.replaceFileBlocks(
      kbId,
      fileId,
      [
        { blockIndex: 0, sectionPath: '研究团队', text: '清华大学软件学院联合发布了新一代知识库检索方案。' },
        { blockIndex: 1, sectionPath: '变更日志', text: '版本 v1.1.1 修复了 C++ 内存泄漏和 ERR_AUTH_401 报错。' },
      ],
      'release-notes.md'
    )

    const tsinghuaHit = await fileLoaders.searchKnowledgeBases([kbId], '清华', { mode: 'keyword' })
    expect(tsinghuaHit.results).toHaveLength(1)
    expect(tsinghuaHit.results[0].chunkIndex).toBe(0)

    const versionHit = await fileLoaders.searchKnowledgeBases([kbId], '1.1.1', { mode: 'keyword' })
    expect(versionHit.results).toHaveLength(1)
    expect(versionHit.results[0].chunkIndex).toBe(1)

    const cppHit = await fileLoaders.searchKnowledgeBases([kbId], 'C++', { mode: 'keyword' })
    expect(cppHit.results).toHaveLength(1)
    expect(cppHit.results[0].chunkIndex).toBe(1)

    await db.execute({
      sql: `INSERT INTO kb_meta (key, value) VALUES ('fts_tokenizer_version', '1')
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      args: [],
    })
    const rebuilt = await kbDb.ensureFtsIndexConsistent()
    expect(rebuilt).toBe(true)
    const rebuiltAgain = await kbDb.ensureFtsIndexConsistent()
    expect(rebuiltAgain).toBe(false)
  })

  test('rebuilds the FTS index in batches without blocking the event loop', async () => {
    const { kbId, fileId } = await createTestKbAndFile('large-handbook.md')
    const db = kbDb.getDatabase()
    const blockCount = 1200
    await db.execute({
      sql: 'UPDATE kb_file SET status = ?, chunk_count = ?, total_chunks = ? WHERE id = ?',
      args: ['done', blockCount, blockCount, fileId],
    })
    await kbDb.replaceFileBlocks(
      kbId,
      fileId,
      Array.from({ length: blockCount }, (_, index) => ({
        blockIndex: index,
        text: index === blockCount - 1 ? 'final block mentions zebracrossing' : `ordinary block ${index}`,
      })),
      'large-handbook.md'
    )
    await db.execute({
      sql: `INSERT INTO kb_meta (key, value) VALUES ('fts_tokenizer_version', '1')
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      args: [],
    })

    const events: string[] = []
    setTimeout(() => events.push('timer'), 0)
    const rebuilt = await kbDb.ensureFtsIndexConsistent()
    events.push('rebuilt')

    expect(rebuilt).toBe(true)
    expect(events).toEqual(['timer', 'rebuilt'])
    const [blockRows, ftsRows] = await Promise.all([
      db.execute('SELECT COUNT(*) AS count FROM kb_block b JOIN kb_file f ON b.file_id = f.id'),
      db.execute('SELECT COUNT(*) AS count FROM kb_block_fts'),
    ])
    expect(Number(ftsRows.rows[0].count)).toBe(Number(blockRows.rows[0].count))
    const lastBlockHit = await fileLoaders.searchKnowledgeBases([kbId], 'zebracrossing', { mode: 'keyword' })
    expect(lastBlockHit.results.map((result) => result.chunkIndex)).toEqual([blockCount - 1])
  })

  test('ranks cross-model multi-KB vector results per embedding model group before RRF fusion', async () => {
    const db = kbDb.getDatabase()
    const { createVectorTable } = await import('../vector-table')

    const kbA = Number(
      (
        await db.execute({
          sql: 'INSERT INTO knowledge_base (name, embedding_model, rerank_model) VALUES (?, ?, ?)',
          args: ['HighBaselineKB', 'bge:model-a', ''],
        })
      ).lastInsertRowid
    )
    const kbB = Number(
      (
        await db.execute({
          sql: 'INSERT INTO knowledge_base (name, embedding_model, rerank_model) VALUES (?, ?, ?)',
          args: ['LowBaselineKB', 'openai:model-b', ''],
        })
      ).lastInsertRowid
    )

    const fileA = Number(
      (
        await db.execute({
          sql: `INSERT INTO kb_file (kb_id, filename, filepath, mime_type, file_size, status, chunk_count, total_chunks)
                VALUES (?, 'high.md', '/tmp/high.md', 'text/markdown', 100, 'done', 45, 45)`,
          args: [kbA],
        })
      ).lastInsertRowid
    )
    const fileB = Number(
      (
        await db.execute({
          sql: `INSERT INTO kb_file (kb_id, filename, filepath, mime_type, file_size, status, chunk_count, total_chunks)
                VALUES (?, 'low.md', '/tmp/low.md', 'text/markdown', 100, 'done', 1, 1)`,
          args: [kbB],
        })
      ).lastInsertRowid
    )

    await kbDb.replaceFileBlocks(
      kbA,
      fileA,
      Array.from({ length: 45 }, (_, idx) => ({ blockIndex: idx, text: `High baseline block ${idx}` })),
      'high.md'
    )
    await kbDb.replaceFileBlocks(kbB, fileB, [{ blockIndex: 0, text: 'Low baseline top hit' }], 'low.md')

    await createVectorTable(db, `kb_${kbA}`, 3)
    await createVectorTable(db, `kb_${kbB}`, 3)

    const highVectors = Array.from({ length: 45 }, (_, idx) => {
      const noise = idx * 0.002
      return [1 - noise, noise, 0]
    })
    await kbDb.getVectorStore().upsert({
      indexName: `kb_${kbA}`,
      ids: highVectors.map((_, idx) => `${fileA}_${idx}`),
      vectors: highVectors,
      metadata: highVectors.map((_, idx) => ({
        fileId: fileA,
        filename: 'high.md',
        mimeType: 'text/markdown',
        chunkIndex: idx,
        text: `High baseline block ${idx}`,
      })),
    })

    await kbDb.getVectorStore().upsert({
      indexName: `kb_${kbB}`,
      ids: [`${fileB}_0`],
      vectors: [[0.4, 0.9165, 0]],
      metadata: [
        {
          fileId: fileB,
          filename: 'low.md',
          mimeType: 'text/markdown',
          chunkIndex: 0,
          text: 'Low baseline top hit',
        },
      ],
    })

    mockEmbedMany.mockResolvedValue({ embeddings: [[1, 0, 0]] })

    const response = await fileLoaders.searchKnowledgeBases([kbA, kbB], 'semantic query', {
      mode: 'semantic',
      limit: 5,
    })
    expect(response.results.some((hit) => hit.kbId === kbB && hit.fileId === fileB)).toBe(true)
    expect(response.results.some((hit) => hit.kbId === kbA && hit.fileId === fileA)).toBe(true)

    mockEmbedMany.mockRejectedValueOnce(new Error('model-a offline'))
    const partial = await fileLoaders.searchKnowledgeBases([kbA, kbB], 'baseline')
    expect(partial.degradedToKeyword).toBeUndefined()
    expect(partial.results.some((hit) => hit.kbId === kbB && hit.matchSource !== 'keyword')).toBe(true)
  })
})
