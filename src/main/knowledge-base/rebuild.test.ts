import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

const {
  testDir,
  mockEmbedMany,
  mockValidateEmbeddingModel,
  mockCreateEmbeddingProviderFromModelString,
  mockClearKnowledgeBaseModelCache,
  mockGetEmbeddingProvider,
} = vi.hoisted(() => {
  const os = require('node:os') as typeof import('node:os')
  const nodePath = require('node:path') as typeof import('node:path')
  return {
    testDir: nodePath.join(os.tmpdir(), `chatbox-kb-rebuild-test-${process.pid}-${Date.now()}`),
    mockEmbedMany: vi.fn(),
    mockValidateEmbeddingModel: vi.fn(),
    mockCreateEmbeddingProviderFromModelString: vi.fn(),
    mockClearKnowledgeBaseModelCache: vi.fn(),
    mockGetEmbeddingProvider: vi.fn(),
  }
})

vi.mock('electron', () => ({
  app: {
    getPath: () => testDir,
  },
  ipcMain: {
    handle: vi.fn(),
  },
  powerMonitor: {
    on: vi.fn(),
  },
  shell: {
    openPath: vi.fn(async () => ''),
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
  getRerankProvider: vi.fn(async () => null),
  createRerankProviderFromModelString: vi.fn(async () => null),
  getVisionProvider: vi.fn(async () => null),
  resolveEffectiveEmbeddingModelString: (model?: string) => model || 'openai:text-embedding-3-small',
  resolveEffectiveRerankModelString: () => undefined,
  clearKnowledgeBaseModelCache: mockClearKnowledgeBaseModelCache,
  validateEmbeddingModel: mockValidateEmbeddingModel,
  createEmbeddingProviderFromModelString: mockCreateEmbeddingProviderFromModelString,
}))

vi.mock('../../shared/models/rerank', () => ({
  rerank: vi.fn(),
}))

import { createVectorTable } from '../vector-table'
import {
  cleanupOrphanStagingVectorTables,
  getDatabase,
  getKnowledgeBaseVectorTable,
  getVectorStore,
  initializeDatabase,
  listFileBlocks,
  replaceFileBlocks,
} from './db'
import { searchKnowledgeBases } from './file-loaders'
import {
  acquireKnowledgeBaseDeleteGuard,
  cancelKnowledgeBaseRebuild,
  estimateKnowledgeBaseRebuild,
  getKnowledgeBaseRebuildStatus,
  joinLegacyChunkTexts,
  releaseKnowledgeBaseDeleteGuard,
  resetRebuildJobsForTesting,
  startChangeEmbeddingModel,
  startUpgradeLegacyIndex,
  waitForKnowledgeBaseRebuildToStop,
} from './rebuild'

async function waitForRebuildTerminal(kbId: number) {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    const status = getKnowledgeBaseRebuildStatus(kbId)
    if (status.status !== 'running' && status.status !== 'cancelling') {
      return status
    }
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  throw new Error(`Rebuild timed out for kbId=${kbId}`)
}

async function listVectorTables(): Promise<string[]> {
  const rs = await getDatabase().execute({
    sql: `SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB 'kb_*' AND name NOT IN ('kb_file', 'kb_block', 'kb_block_fts', 'kb_meta') AND name NOT GLOB 'kb_block_fts_*' ORDER BY name`,
    args: [],
  })
  return rs.rows.map((row) => String(row.name))
}

describe('knowledge base blue-green rebuild and upgrade', () => {
  beforeAll(async () => {
    fs.mkdirSync(testDir, { recursive: true })
    await initializeDatabase()
  })

  afterAll(() => {
    fs.rmSync(testDir, { recursive: true, force: true })
  })

  beforeEach(async () => {
    vi.clearAllMocks()
    resetRebuildJobsForTesting()
    mockValidateEmbeddingModel.mockResolvedValue(undefined)
    mockCreateEmbeddingProviderFromModelString.mockImplementation(async (model: string) => ({ modelId: model }))
    mockGetEmbeddingProvider.mockResolvedValue({ modelId: 'active-model' })

    const db = getDatabase()
    const tables = await listVectorTables()
    for (const table of tables) {
      await db.execute(`DROP TABLE IF EXISTS "${table}"`)
    }
    await db.execute('DELETE FROM kb_block')
    await db.execute('DELETE FROM kb_file')
    await db.execute('DELETE FROM knowledge_base')
  })

  async function seedKnowledgeBase(options?: {
    embeddingModel?: string
    dim?: number
    indexVersion?: number
    text?: string
    filepath?: string
  }): Promise<{ kbId: number; fileId: number }> {
    const db = getDatabase()
    const dim = options?.dim ?? 3
    const embeddingModel = options?.embeddingModel ?? 'openai:model-a'
    const indexVersion = options?.indexVersion ?? 2
    const text = options?.text ?? '# Intro\nBlue green rebuild keeps search online.\n\n## Details\nSecond section.'
    const filepath = options?.filepath ?? path.join(testDir, 'missing.md')

    const kbRes = await db.execute({
      sql: 'INSERT INTO knowledge_base (name, embedding_model) VALUES (?, ?)',
      args: ['Docs', embeddingModel],
    })
    const kbId = Number(kbRes.lastInsertRowid)
    const fileRes = await db.execute({
      sql: `INSERT INTO kb_file (kb_id, filename, filepath, mime_type, file_size, chunk_count, total_chunks, status, index_version)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'done', ?)`,
      args: [kbId, 'guide.md', filepath, 'text/markdown', text.length, 1, 1, indexVersion],
    })
    const fileId = Number(fileRes.lastInsertRowid)
    await replaceFileBlocks(kbId, fileId, [{ blockIndex: 0, sectionPath: 'Intro', text }], 'guide.md')
    await createVectorTable(db, `kb_${kbId}`, dim)
    await getVectorStore().upsert({
      indexName: `kb_${kbId}`,
      vectors: [Array.from({ length: dim }, (_, i) => (i === 0 ? 1 : 0))],
      ids: [`${fileId}_0`],
      metadata: [{ fileId, filename: 'guide.md', chunkIndex: 0, text }],
    })
    return { kbId, fileId }
  }

  test('switches embedding model across dimensions while keeping the default vector table name', async () => {
    const { kbId } = await seedKnowledgeBase({ embeddingModel: 'on-device:e5-small', dim: 3 })

    mockEmbedMany.mockImplementation(async ({ values }: { values: string[] }) => ({
      embeddings: values.map(() => [0.2, 0.4, 0.6, 0.8, 1.0]),
    }))

    const estimate = await estimateKnowledgeBaseRebuild(kbId, 'change-embedding')
    expect(estimate.fileCount).toBe(1)
    expect(estimate.blockCount).toBe(1)
    expect(estimate.estimatedTokens).toBeGreaterThan(0)

    await startChangeEmbeddingModel(kbId, 'openai:text-embedding-3-small')
    const finalStatus = await waitForRebuildTerminal(kbId)

    expect(finalStatus.error).toBeUndefined()
    expect(finalStatus).toMatchObject({ status: 'completed', processedFiles: 1 })
    expect(mockClearKnowledgeBaseModelCache).toHaveBeenCalledWith(kbId)

    const kbRow = (
      await getDatabase().execute({
        sql: 'SELECT embedding_model, vector_table FROM knowledge_base WHERE id = ?',
        args: [kbId],
      })
    ).rows[0]
    expect(kbRow.embedding_model).toBe('openai:text-embedding-3-small')
    expect(kbRow.vector_table).toBeNull()
    expect(await listVectorTables()).toEqual([`kb_${kbId}`])

    const searchResult = await searchKnowledgeBases([kbId], 'blue green rebuild', { mode: 'semantic' })
    expect(searchResult.results).toHaveLength(1)
    expect(searchResult.results[0].filename).toBe('guide.md')
  })

  test('restores the previous table if the model update fails during cutover', async () => {
    const { kbId } = await seedKnowledgeBase()
    const db = getDatabase()
    mockEmbedMany.mockImplementation(async ({ values }: { values: string[] }) => ({
      embeddings: values.map(() => [0, 1, 0, 0]),
    }))
    await db.execute(`CREATE TRIGGER reject_change BEFORE UPDATE OF embedding_model ON knowledge_base
      BEGIN SELECT RAISE(ABORT, 'model update rejected'); END`)
    try {
      await startChangeEmbeddingModel(kbId, 'openai:model-b')
      expect((await waitForRebuildTerminal(kbId)).status).toBe('failed')
      expect(await listVectorTables()).toEqual([`kb_${kbId}`])
      const hits = await getVectorStore().query({ indexName: `kb_${kbId}`, queryVector: [1, 0, 0], topK: 1 })
      expect(hits[0].score).toBeCloseTo(1)
    } finally {
      await db.execute('DROP TRIGGER reject_change')
    }
  })

  test('never queries the replacement index with an in-flight vector from the previous model', async () => {
    const { kbId } = await seedKnowledgeBase()
    mockEmbedMany.mockImplementation(async ({ values }: { values: string[] }) => ({
      embeddings: values.map(() => [0, 1, 0]),
    }))
    mockEmbedMany.mockImplementationOnce(async () => {
      await startChangeEmbeddingModel(kbId, 'openai:model-b')
      await waitForRebuildTerminal(kbId)
      return { embeddings: [[1, 0, 0]] }
    })
    const query = vi.spyOn(getVectorStore(), 'query')
    try {
      const response = await searchKnowledgeBases([kbId], 'blue green')
      expect(getKnowledgeBaseRebuildStatus(kbId).status).toBe('completed')
      expect(query).not.toHaveBeenCalled()
      expect(response.degradedToKeyword).toBe(true)
      expect(response.results[0].filename).toBe('guide.md')
    } finally {
      query.mockRestore()
    }
  })

  test('keeps old index searchable during rebuild and rolls back cleanly on cancel', async () => {
    const { kbId } = await seedKnowledgeBase({ embeddingModel: 'openai:model-a', dim: 3 })

    let releaseFirstBatch!: () => void
    let enteredRebuildEmbed!: () => void
    const firstBatchEntered = new Promise<void>((resolve) => {
      enteredRebuildEmbed = resolve
    })
    const firstBatchGate = new Promise<void>((resolve) => {
      releaseFirstBatch = resolve
    })

    mockEmbedMany.mockImplementation(
      async ({
        model,
        values,
        abortSignal,
      }: {
        model: { modelId?: string }
        values: string[]
        abortSignal?: AbortSignal
      }) => {
        if (model?.modelId === 'openai:model-b') {
          enteredRebuildEmbed()
          await new Promise<void>((resolve, reject) => {
            if (abortSignal?.aborted) {
              reject(new Error('aborted'))
              return
            }
            const onAbort = () => reject(new Error('aborted'))
            abortSignal?.addEventListener('abort', onAbort, { once: true })
            void firstBatchGate.then(() => {
              abortSignal?.removeEventListener('abort', onAbort)
              resolve()
            })
          })
          return { embeddings: values.map(() => [0, 1, 0, 0]) }
        }
        return { embeddings: values.map(() => [1, 0, 0]) }
      }
    )

    await startChangeEmbeddingModel(kbId, 'openai:model-b')
    await firstBatchEntered

    const searchWhileRebuilding = await searchKnowledgeBases([kbId], 'blue green', { mode: 'semantic' })
    expect(searchWhileRebuilding.results).toHaveLength(1)

    cancelKnowledgeBaseRebuild(kbId)
    releaseFirstBatch()
    await waitForKnowledgeBaseRebuildToStop(kbId)
    const status = getKnowledgeBaseRebuildStatus(kbId)
    expect(status.status).toBe('cancelled')

    const activeTable = await getKnowledgeBaseVectorTable(kbId)
    expect(activeTable).toBe(`kb_${kbId}`)
    expect(await listVectorTables()).toEqual([`kb_${kbId}`])

    const kbRow = (
      await getDatabase().execute({
        sql: 'SELECT embedding_model FROM knowledge_base WHERE id = ?',
        args: [kbId],
      })
    ).rows[0]
    expect(kbRow.embedding_model).toBe('openai:model-a')
  })

  test('cleans up orphaned staging tables on startup without touching active tables', async () => {
    const { kbId } = await seedKnowledgeBase({ embeddingModel: 'openai:model-a', dim: 3 })
    const db = getDatabase()
    await createVectorTable(db, `kb_${kbId}_g111111111`, 3)
    await createVectorTable(db, `kb_${kbId}_g222222222`, 3)
    await db.execute({
      sql: 'UPDATE knowledge_base SET vector_table = ? WHERE id = ?',
      args: [`kb_${kbId}_g222222222`, kbId],
    })

    const dropped = await cleanupOrphanStagingVectorTables()
    expect(dropped).toBe(2)
    expect(await listVectorTables()).toEqual([`kb_${kbId}_g222222222`])
  })

  test('joins legacy chunks without duplicating the overlap between neighbours', () => {
    const overlap = 'Hotel allowance is capped at 600 per night.'
    expect(
      joinLegacyChunkTexts([
        `Travel policy intro. ${overlap}`,
        `${overlap} Meals are reimbursed.`,
        'Unrelated appendix.',
      ])
    ).toBe(`Travel policy intro. ${overlap} Meals are reimbursed.\n\nUnrelated appendix.`)
  })

  test('upgrades legacy v1 files to v2 structured blocks while preserving existing v2 file vectors', async () => {
    const legacyText = '# Chapter 1\nLegacy chapter one content.\n\n## Section 1.1\nLegacy subsection details.'
    const { kbId, fileId: legacyFileId } = await seedKnowledgeBase({
      embeddingModel: 'openai:model-a',
      dim: 3,
      indexVersion: 1,
      text: legacyText,
    })

    const db = getDatabase()
    const v2FileRes = await db.execute({
      sql: `INSERT INTO kb_file (kb_id, filename, filepath, mime_type, file_size, chunk_count, total_chunks, status, index_version)
            VALUES (?, 'already-v2.md', '', 'text/markdown', 40, 1, 1, 'done', 2)`,
      args: [kbId],
    })
    const v2FileId = Number(v2FileRes.lastInsertRowid)
    await replaceFileBlocks(
      kbId,
      v2FileId,
      [{ blockIndex: 0, sectionPath: 'V2', text: 'Existing V2 text.' }],
      'already-v2.md'
    )
    await getVectorStore().upsert({
      indexName: `kb_${kbId}`,
      vectors: [[0, 1, 0]],
      ids: [`${v2FileId}_0`],
      metadata: [{ fileId: v2FileId, filename: 'already-v2.md', chunkIndex: 0, text: 'Existing V2 text.' }],
    })

    mockEmbedMany.mockImplementation(async ({ values }: { values: string[] }) => ({
      embeddings: values.map(() => [1, 0, 0]),
    }))

    const estimate = await estimateKnowledgeBaseRebuild(kbId, 'upgrade-legacy')
    expect(estimate.legacyFileCount).toBe(1)
    expect(estimate.fileCount).toBe(1)

    await startUpgradeLegacyIndex(kbId)
    const finalStatus = await waitForRebuildTerminal(kbId)
    expect(finalStatus.status).toBe('completed')

    const upgradedFile = (
      await db.execute({
        sql: 'SELECT index_version FROM kb_file WHERE id = ?',
        args: [legacyFileId],
      })
    ).rows[0]
    expect(Number(upgradedFile.index_version)).toBe(2)

    const upgradedBlocks = await listFileBlocks(legacyFileId)
    expect(upgradedBlocks.some((b) => b.sectionPath?.includes('Chapter 1'))).toBe(true)

    const activeTable = await getKnowledgeBaseVectorTable(kbId)
    expect(activeTable).toBe(`kb_${kbId}`)
    expect(await listVectorTables()).toEqual([activeTable])
    const v2Vectors = await db.execute({
      sql: `SELECT COUNT(*) AS count FROM "${activeTable}" WHERE json_extract(metadata, '$.fileId') = ?`,
      args: [v2FileId],
    })
    expect(Number(v2Vectors.rows[0].count)).toBe(1)
  })

  test('rejects concurrent rebuild attempts during model validation window', async () => {
    const { kbId } = await seedKnowledgeBase({ embeddingModel: 'openai:model-a', dim: 3 })
    let releaseValidation!: () => void
    mockValidateEmbeddingModel.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseValidation = resolve
        })
    )
    mockEmbedMany.mockImplementation(async ({ values }: { values: string[] }) => ({
      embeddings: values.map(() => [0.5, 0.5, 0.5]),
    }))

    const first = startChangeEmbeddingModel(kbId, 'openai:model-b')
    await expect(startChangeEmbeddingModel(kbId, 'openai:model-c')).rejects.toThrow(/already in progress/i)

    releaseValidation()
    await first
    const status = await waitForRebuildTerminal(kbId)
    expect(status.status).toBe('completed')
  })

  test('drops old-dimension vector table when switching model on a KB with zero-chunk done files', async () => {
    const db = getDatabase()
    const kbRes = await db.execute({
      sql: 'INSERT INTO knowledge_base (name, embedding_model) VALUES (?, ?)',
      args: ['EmptyDone', 'openai:model-a'],
    })
    const kbId = Number(kbRes.lastInsertRowid)
    await db.execute({
      sql: `INSERT INTO kb_file (kb_id, filename, filepath, mime_type, file_size, chunk_count, total_chunks, status, index_version)
            VALUES (?, 'empty.pdf', '', 'application/pdf', 0, 0, 0, 'done', 2)`,
      args: [kbId],
    })
    await createVectorTable(db, `kb_${kbId}`, 3)

    await startChangeEmbeddingModel(kbId, 'openai:model-b')
    const status = await waitForRebuildTerminal(kbId)
    expect(status.error).toBeUndefined()
    expect(status.status).toBe('completed')
    expect(await listVectorTables()).toEqual([])
  })

  test('waitForKnowledgeBaseRebuildToStop aborts and awaits startup during validateEmbeddingModel', async () => {
    const { kbId } = await seedKnowledgeBase({ embeddingModel: 'openai:model-a', dim: 3 })
    let validationStarted!: () => void
    const startedPromise = new Promise<void>((resolve) => {
      validationStarted = resolve
    })
    mockValidateEmbeddingModel.mockImplementationOnce(
      (_model: string, signal?: AbortSignal) =>
        new Promise<void>((_resolve, reject) => {
          validationStarted()
          signal?.addEventListener('abort', () => reject(new Error('Validation aborted')), { once: true })
        })
    )

    const startPromise = startChangeEmbeddingModel(kbId, 'openai:model-b')
    await startedPromise

    acquireKnowledgeBaseDeleteGuard(kbId)
    try {
      await waitForKnowledgeBaseRebuildToStop(kbId)
      await expect(startPromise).rejects.toThrow(/aborted|cancelled/i)
      expect(getKnowledgeBaseRebuildStatus(kbId).status).toBe('idle')
    } finally {
      releaseKnowledgeBaseDeleteGuard(kbId)
    }
  })
})
