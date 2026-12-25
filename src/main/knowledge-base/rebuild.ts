import fs from 'node:fs'
import path from 'node:path'
import {
  KNOWLEDGE_BASE_MAX_PARSED_CONTENT_SIZE,
  KNOWLEDGE_BASE_PARSED_CONTENT_TOO_LARGE_ERROR,
} from '../../shared/knowledge-base'
import type {
  KnowledgeBaseRebuildEstimate,
  KnowledgeBaseRebuildMode,
  KnowledgeBaseRebuildState,
} from '../../shared/types'
import {
  buildAttachmentChunks,
  buildChildChunksFromParents,
  buildEmbeddedText,
  type ChildChunk,
  type ParentBlock,
} from '../document-chunking'
import { embedManyWithRetry } from '../rag-embedding'
import { getLogger } from '../util'
import { createVectorTable, getLibSqlVectorClient } from '../vector-table'
import {
  dropVectorTable,
  getDatabase,
  getVectorStore,
  getVectorTableDimension,
  type KbBlockInput,
  listFileBlocks,
  replaceFileBlocks,
  resolveVectorTableName,
  runSerializedWrite,
  waitForLegacyBackfill,
  withTransaction,
} from './db'
import {
  clearKnowledgeBaseModelCache,
  createEmbeddingProviderFromModelString,
  resolveEffectiveEmbeddingModelString,
  validateEmbeddingModel,
} from './model-providers'
import { LocalParser } from './parsers/local-parser'

const log = getLogger('knowledge-base:rebuild')
const REBUILD_BATCH_SIZE = 50
const ESTIMATED_CHARS_PER_TOKEN = 3
const LEGACY_CHUNK_MAX_OVERLAP = 400
const LEGACY_CHUNK_MIN_OVERLAP = 20

interface InternalRebuildJob {
  state: KnowledgeBaseRebuildState
  abortController: AbortController
  promise: Promise<void>
}

interface StartingRebuildJob {
  abortController: AbortController
  promise: Promise<void>
}

export function joinLegacyChunkTexts(chunks: string[]): string {
  let merged = ''
  for (const chunk of chunks) {
    if (!merged) {
      merged = chunk
      continue
    }
    const overlap = findLegacyChunkOverlap(merged, chunk)
    merged += overlap > 0 ? chunk.slice(overlap) : `\n\n${chunk}`
  }
  return merged
}

function findLegacyChunkOverlap(previous: string, next: string): number {
  const upper = Math.min(LEGACY_CHUNK_MAX_OVERLAP, previous.length, next.length)
  for (let length = upper; length >= LEGACY_CHUNK_MIN_OVERLAP; length--) {
    if (previous.endsWith(next.slice(0, length))) {
      return length
    }
  }
  return 0
}

const rebuildJobs = new Map<number, InternalRebuildJob>()
const startingJobs = new Map<number, StartingRebuildJob>()
const deletingKbIds = new Set<number>()

function beginStartingRebuild(kbId: number): {
  abortController: AbortController
  finish: () => void
} {
  const abortController = new AbortController()
  let resolveStarting = () => {}
  const promise = new Promise<void>((resolve) => {
    resolveStarting = resolve
  })
  startingJobs.set(kbId, { abortController, promise })
  let finished = false
  return {
    abortController,
    finish: () => {
      if (finished) return
      finished = true
      startingJobs.delete(kbId)
      resolveStarting()
    },
  }
}

function assertRebuildNotCancelled(kbId: number, signal: AbortSignal): void {
  if (signal.aborted || deletingKbIds.has(kbId)) {
    throw new Error('Rebuild cancelled')
  }
}

function cloneState(state: KnowledgeBaseRebuildState): KnowledgeBaseRebuildState {
  return { ...state }
}

function createIdleState(kbId: number): KnowledgeBaseRebuildState {
  return {
    kbId,
    status: 'idle',
    processedFiles: 0,
    totalFiles: 0,
    processedChunks: 0,
    totalChunks: 0,
  }
}

export function isKnowledgeBaseRebuilding(kbId: number): boolean {
  if (startingJobs.has(kbId) || deletingKbIds.has(kbId)) {
    return true
  }
  const job = rebuildJobs.get(kbId)
  return Boolean(job && (job.state.status === 'running' || job.state.status === 'cancelling'))
}

export function getKnowledgeBaseRebuildStatus(kbId: number): KnowledgeBaseRebuildState {
  const job = rebuildJobs.get(kbId)
  return job ? cloneState(job.state) : createIdleState(kbId)
}

export function cancelKnowledgeBaseRebuild(kbId: number): KnowledgeBaseRebuildState {
  const starting = startingJobs.get(kbId)
  if (starting) {
    starting.abortController.abort(new Error('Rebuild cancelled by user'))
  }
  const job = rebuildJobs.get(kbId)
  if (!job) {
    return createIdleState(kbId)
  }
  if (job.state.status === 'running') {
    job.state.status = 'cancelling'
    job.abortController.abort(new Error('Rebuild cancelled by user'))
  }
  return cloneState(job.state)
}

export async function waitForKnowledgeBaseRebuildToStop(kbId: number): Promise<void> {
  const starting = startingJobs.get(kbId)
  if (starting) {
    starting.abortController.abort(new Error('Rebuild cancelled'))
    await starting.promise.catch(() => {})
  }
  const job = rebuildJobs.get(kbId)
  if (!job) return
  if (job.state.status === 'running' || job.state.status === 'cancelling') {
    job.state.status = 'cancelling'
    job.abortController.abort(new Error('Rebuild cancelled'))
  }
  await job.promise.catch(() => {})
}

export function acquireKnowledgeBaseDeleteGuard(kbId: number): void {
  deletingKbIds.add(kbId)
}

export function releaseKnowledgeBaseDeleteGuard(kbId: number): void {
  deletingKbIds.delete(kbId)
}

export function clearRebuildJob(kbId: number): void {
  rebuildJobs.delete(kbId)
}

export function resetRebuildJobsForTesting(): void {
  rebuildJobs.clear()
  startingJobs.clear()
  deletingKbIds.clear()
}

export async function estimateKnowledgeBaseRebuild(
  kbId: number,
  mode: KnowledgeBaseRebuildMode = 'change-embedding'
): Promise<KnowledgeBaseRebuildEstimate> {
  const db = getDatabase()
  const fileStatsRs = await db.execute({
    sql: `SELECT
            SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS done_count,
            SUM(CASE WHEN status = 'done' AND COALESCE(index_version, 1) < 2 THEN 1 ELSE 0 END) AS legacy_count,
            SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END) AS processing_count
          FROM kb_file
          WHERE kb_id = ?`,
    args: [kbId],
  })
  const statsRow = fileStatsRs.rows[0]
  const doneCount = Number(statsRow?.done_count ?? 0)
  const legacyFileCount = Number(statsRow?.legacy_count ?? 0)
  const processingFileCount = Number(statsRow?.processing_count ?? 0)

  const blockSql =
    mode === 'upgrade-legacy'
      ? `SELECT COUNT(*) AS block_count, COALESCE(SUM(LENGTH(b.text)), 0) AS total_chars
         FROM kb_block b
         JOIN kb_file f ON b.file_id = f.id
         WHERE b.kb_id = ? AND f.status = 'done' AND COALESCE(f.index_version, 1) < 2`
      : `SELECT COUNT(*) AS block_count, COALESCE(SUM(LENGTH(b.text)), 0) AS total_chars
         FROM kb_block b
         JOIN kb_file f ON b.file_id = f.id
         WHERE b.kb_id = ? AND f.status = 'done'`
  const blockStatsRs = await db.execute({
    sql: blockSql,
    args: [kbId],
  })
  const blockRow = blockStatsRs.rows[0]
  const blockCount = Number(blockRow?.block_count ?? 0)
  const totalChars = Number(blockRow?.total_chars ?? 0)

  return {
    kbId,
    fileCount: mode === 'upgrade-legacy' ? legacyFileCount : doneCount,
    blockCount,
    estimatedTokens: totalChars > 0 ? Math.ceil(totalChars / ESTIMATED_CHARS_PER_TOKEN) : 0,
    legacyFileCount,
    processingFileCount,
  }
}

interface DoneFileRow {
  id: number
  filename: string
  filepath: string
  mimeType: string
  chunkCount: number
  indexVersion: number
  parsedRemotely: boolean
}

async function loadDoneFiles(kbId: number): Promise<DoneFileRow[]> {
  const db = getDatabase()
  const rs = await db.execute({
    sql: `SELECT id, filename, filepath, mime_type, chunk_count, index_version, parsed_remotely
          FROM kb_file
          WHERE kb_id = ? AND status = 'done'
          ORDER BY id ASC`,
    args: [kbId],
  })
  return rs.rows.map((row) => ({
    id: Number(row.id),
    filename: String(row.filename ?? ''),
    filepath: String(row.filepath ?? ''),
    mimeType: String(row.mime_type ?? ''),
    chunkCount: Number(row.chunk_count ?? 0),
    indexVersion: Number(row.index_version ?? 1),
    parsedRemotely: Boolean(row.parsed_remotely),
  }))
}

async function readKbAndVerifyNotProcessing(kbId: number): Promise<{
  embeddingModel: string
  vectorTable: string
}> {
  return runSerializedWrite(async () => {
    const db = getDatabase()
    const kbRs = await db.execute({
      sql: 'SELECT id, embedding_model, vector_table FROM knowledge_base WHERE id = ?',
      args: [kbId],
    })
    const kbRow = kbRs.rows[0]
    if (!kbRow) {
      throw new Error(`Knowledge base ${kbId} not found`)
    }
    const processingRs = await db.execute({
      sql: `SELECT COUNT(*) AS count FROM kb_file WHERE kb_id = ? AND status = 'processing'`,
      args: [kbId],
    })
    if (Number(processingRs.rows[0]?.count ?? 0) > 0) {
      throw new Error('Please wait for files currently being indexed to finish or pause them before rebuilding.')
    }
    return {
      embeddingModel: String(kbRow.embedding_model ?? ''),
      vectorTable: resolveVectorTableName(kbId, kbRow.vector_table),
    }
  })
}

function allocateStagingTableName(kbId: number, currentTable: string): string {
  let generation = Date.now()
  let candidate = `kb_${kbId}_g${generation}`
  while (candidate === currentTable) {
    generation += 1
    candidate = `kb_${kbId}_g${generation}`
  }
  return candidate
}

async function isReadableRegularFile(filepath: string): Promise<boolean> {
  if (!filepath.trim() || !path.isAbsolute(filepath)) {
    return false
  }
  try {
    const stat = await fs.promises.stat(filepath)
    return stat.isFile()
  } catch {
    return false
  }
}

async function buildChildChunksForExistingBlocks(file: DoneFileRow): Promise<ChildChunk[]> {
  const blocks = await listFileBlocks(file.id)
  if (blocks.length === 0) {
    if (file.chunkCount > 0) {
      throw new Error(`Stored text blocks are missing for "${file.filename}". Please re-index the file first.`)
    }
    return []
  }
  if (file.indexVersion >= 2) {
    const parentBlocks: ParentBlock[] = blocks.map((block) => ({
      parentOrder: block.blockIndex,
      sectionPath: block.sectionPath,
      pageStart: block.pageStart,
      pageEnd: block.pageEnd,
      text: block.text,
      charCount: block.text.length,
      tokenEstimate: Math.ceil(block.text.length / ESTIMATED_CHARS_PER_TOKEN),
    }))
    return await buildChildChunksFromParents(parentBlocks, file.filename)
  }
  return blocks.map((block, order) => ({
    parentOrder: block.blockIndex,
    chunkOrder: order,
    sectionPath: block.sectionPath,
    pageStart: block.pageStart,
    pageEnd: block.pageEnd,
    rawText: block.text,
    tokenEstimate: Math.ceil(block.text.length / ESTIMATED_CHARS_PER_TOKEN),
  }))
}

async function embedAndStoreFilePlans(params: {
  stagingTable: string
  embeddingModelString: string
  plans: Array<{ file: DoneFileRow; children: ChildChunk[] }>
  job: InternalRebuildJob
  initialCreatedTable?: boolean
  initialVectorDimension?: number | null
  countProgress?: boolean
}): Promise<{ createdTable: boolean; vectorDimension: number | null }> {
  const { stagingTable, embeddingModelString, plans, job } = params
  const countProgress = params.countProgress !== false
  const embeddingInstance = await createEmbeddingProviderFromModelString(embeddingModelString)
  const vectorStore = getVectorStore()
  const vectorClient = getLibSqlVectorClient(vectorStore)
  const signal = job.abortController.signal
  let createdTable = params.initialCreatedTable ?? false
  let vectorDimension: number | null = params.initialVectorDimension ?? null

  for (const plan of plans) {
    if (signal.aborted) {
      throw new Error('Rebuild cancelled by user')
    }
    const { file, children } = plan
    for (let offset = 0; offset < children.length; offset += REBUILD_BATCH_SIZE) {
      if (signal.aborted) {
        throw new Error('Rebuild cancelled by user')
      }
      const batch = children.slice(offset, offset + REBUILD_BATCH_SIZE)
      const batchTexts = batch.map((chunk) =>
        buildEmbeddedText({
          filename: file.filename,
          sectionPath: chunk.sectionPath,
          pageStart: chunk.pageStart,
          pageEnd: chunk.pageEnd,
          text: chunk.rawText,
        })
      )
      const embeddingResult = await embedManyWithRetry(embeddingInstance, batchTexts, {
        abortSignal: signal,
        onRetry: (attempt, maxRetries, error) => {
          log.warn(
            `[REBUILD] Retrying embedding for file ${file.filename} (attempt ${attempt}/${maxRetries}): ${error instanceof Error ? error.message : String(error)}`
          )
        },
      })
      if (signal.aborted) {
        throw new Error('Rebuild cancelled by user')
      }
      const embeddings = embeddingResult.embeddings
      if (!Array.isArray(embeddings) || embeddings.length !== batch.length || !embeddings[0]?.length) {
        throw new Error('Embedding provider returned unexpected vector batch')
      }
      const expectedDimension = vectorDimension ?? embeddings[0].length
      for (const vector of embeddings) {
        if (!Array.isArray(vector) || vector.length !== expectedDimension) {
          throw new Error('Embedding provider returned inconsistent vector dimensions')
        }
      }
      if (!createdTable) {
        vectorDimension = expectedDimension
        await runSerializedWrite(() => createVectorTable(vectorClient, stagingTable, expectedDimension))
        createdTable = true
      }
      const ids = batch.map((chunk) => `${file.id}_${chunk.chunkOrder}`)
      const metadata = batch.map((chunk) => ({
        fileId: file.id,
        filename: file.filename,
        mimeType: file.mimeType,
        chunkIndex: chunk.parentOrder,
        parentBlockIndex: chunk.parentOrder,
        childOrder: chunk.chunkOrder,
        ...(chunk.sectionPath ? { sectionPath: chunk.sectionPath } : {}),
        ...(chunk.pageStart !== undefined ? { pageStart: chunk.pageStart } : {}),
        ...(chunk.pageEnd !== undefined ? { pageEnd: chunk.pageEnd } : {}),
        text: chunk.rawText,
      }))
      await runSerializedWrite(() =>
        vectorStore.upsert({
          indexName: stagingTable,
          vectors: embeddings,
          ids,
          metadata,
        })
      )
      if (countProgress) {
        job.state.processedChunks += batch.length
      }
    }
    if (countProgress) {
      job.state.processedFiles += 1
    }
  }

  return { createdTable, vectorDimension }
}

export async function startChangeEmbeddingModel(
  kbId: number,
  newEmbeddingModel: string
): Promise<KnowledgeBaseRebuildState> {
  const trimmedModel = newEmbeddingModel.trim()
  if (!trimmedModel) {
    throw new Error('Embedding model is required')
  }
  if (isKnowledgeBaseRebuilding(kbId)) {
    throw new Error('A rebuild is already in progress for this knowledge base.')
  }

  const starting = beginStartingRebuild(kbId)
  try {
    const current = await readKbAndVerifyNotProcessing(kbId)
    if (current.embeddingModel === trimmedModel) {
      throw new Error('Selected embedding model is already active for this knowledge base.')
    }

    await validateEmbeddingModel(trimmedModel, starting.abortController.signal)
    assertRebuildNotCancelled(kbId, starting.abortController.signal)
    await waitForLegacyBackfill()
    assertRebuildNotCancelled(kbId, starting.abortController.signal)

    const doneFiles = await loadDoneFiles(kbId)
    assertRebuildNotCancelled(kbId, starting.abortController.signal)
    if (doneFiles.length === 0) {
      await withTransaction(async () => {
        const db = getDatabase()
        const kbCheck = await db.execute({
          sql: 'SELECT id FROM knowledge_base WHERE id = ?',
          args: [kbId],
        })
        if (!kbCheck.rows[0]) {
          throw new Error(`Knowledge base ${kbId} not found`)
        }
        await db.execute({
          sql: 'UPDATE knowledge_base SET embedding_model = ?, vector_table = NULL WHERE id = ?',
          args: [trimmedModel, kbId],
        })
        await db.execute({
          sql: `UPDATE kb_file SET chunk_count = 0, total_chunks = 0 WHERE kb_id = ? AND status != 'done'`,
          args: [kbId],
        })
      })
      clearKnowledgeBaseModelCache(kbId)
      await dropVectorTable(current.vectorTable).catch((error) => {
        log.warn(`[REBUILD] Failed to drop empty vector table ${current.vectorTable}:`, error)
      })
      const completedState: KnowledgeBaseRebuildState = {
        kbId,
        mode: 'change-embedding',
        status: 'completed',
        targetEmbeddingModel: trimmedModel,
        processedFiles: 0,
        totalFiles: 0,
        processedChunks: 0,
        totalChunks: 0,
        startedAt: Date.now(),
        finishedAt: Date.now(),
      }
      if (!deletingKbIds.has(kbId)) {
        rebuildJobs.set(kbId, {
          state: completedState,
          abortController: new AbortController(),
          promise: Promise.resolve(),
        })
      }
      return cloneState(completedState)
    }

    const abortController = new AbortController()
    const state: KnowledgeBaseRebuildState = {
      kbId,
      mode: 'change-embedding',
      status: 'running',
      targetEmbeddingModel: trimmedModel,
      processedFiles: 0,
      totalFiles: doneFiles.length,
      processedChunks: 0,
      totalChunks: 0,
      startedAt: Date.now(),
    }

    const job: InternalRebuildJob = {
      state,
      abortController,
      promise: Promise.resolve(),
    }
    rebuildJobs.set(kbId, job)

    const stagingTable = allocateStagingTableName(kbId, current.vectorTable)

    job.promise = (async () => {
      let swapped = false
      try {
        const plans: Array<{ file: DoneFileRow; children: ChildChunk[] }> = []
        let totalChunks = 0
        for (const file of doneFiles) {
          if (abortController.signal.aborted) {
            throw new Error('Rebuild cancelled by user')
          }
          const children = await buildChildChunksForExistingBlocks(file)
          plans.push({ file, children })
          totalChunks += children.length
        }
        job.state.totalChunks = totalChunks

        const { createdTable } = await embedAndStoreFilePlans({
          stagingTable,
          embeddingModelString: trimmedModel,
          plans,
          job,
        })

        if (abortController.signal.aborted) {
          throw new Error('Rebuild cancelled by user')
        }

        let oldTableToDrop: string | null = null
        await withTransaction(async () => {
          const db = getDatabase()
          const kbCheck = await db.execute({
            sql: 'SELECT id, vector_table FROM knowledge_base WHERE id = ?',
            args: [kbId],
          })
          if (!kbCheck.rows[0]) {
            throw new Error(`Knowledge base ${kbId} was deleted during rebuild`)
          }
          oldTableToDrop = resolveVectorTableName(kbId, kbCheck.rows[0].vector_table)
          await db.execute({
            sql: 'UPDATE knowledge_base SET embedding_model = ?, vector_table = ? WHERE id = ?',
            args: [trimmedModel, createdTable ? stagingTable : null, kbId],
          })
          for (const plan of plans) {
            await db.execute({
              sql: 'UPDATE kb_file SET chunk_count = ?, total_chunks = ? WHERE id = ?',
              args: [plan.children.length, plan.children.length, plan.file.id],
            })
          }
          await db.execute({
            sql: `UPDATE kb_file SET chunk_count = 0, total_chunks = 0 WHERE kb_id = ? AND status != 'done'`,
            args: [kbId],
          })
        })
        swapped = true
        clearKnowledgeBaseModelCache(kbId)

        if (oldTableToDrop && oldTableToDrop !== stagingTable) {
          await dropVectorTable(oldTableToDrop).catch((error) => {
            log.warn(`[REBUILD] Failed to drop previous vector table ${oldTableToDrop}:`, error)
          })
        }

        job.state.status = 'completed'
        job.state.finishedAt = Date.now()
        log.info(`[REBUILD] Switched embedding model for kbId=${kbId} to ${trimmedModel} (${stagingTable})`)
      } catch (error) {
        if (!swapped) {
          await dropVectorTable(stagingTable).catch((dropError) => {
            log.warn(`[REBUILD] Failed to clean up staging table ${stagingTable}:`, dropError)
          })
        }
        if (abortController.signal.aborted) {
          job.state.status = 'cancelled'
          job.state.error = undefined
        } else {
          job.state.status = 'failed'
          job.state.error = error instanceof Error ? error.message : String(error)
          log.error(`[REBUILD] Failed to change embedding model for kbId=${kbId}:`, error)
        }
        job.state.finishedAt = Date.now()
      }
    })()

    return cloneState(job.state)
  } finally {
    starting.finish()
  }
}

export async function startUpgradeLegacyIndex(kbId: number): Promise<KnowledgeBaseRebuildState> {
  if (isKnowledgeBaseRebuilding(kbId)) {
    throw new Error('A rebuild is already in progress for this knowledge base.')
  }

  const starting = beginStartingRebuild(kbId)
  try {
    const current = await readKbAndVerifyNotProcessing(kbId)
    const effectiveModel = resolveEffectiveEmbeddingModelString(current.embeddingModel)
    if (!effectiveModel) {
      throw new Error('No embedding model configured for this knowledge base.')
    }

    await validateEmbeddingModel(effectiveModel, starting.abortController.signal)
    assertRebuildNotCancelled(kbId, starting.abortController.signal)
    await waitForLegacyBackfill()
    assertRebuildNotCancelled(kbId, starting.abortController.signal)

    const doneFiles = await loadDoneFiles(kbId)
    assertRebuildNotCancelled(kbId, starting.abortController.signal)
    const legacyFiles = doneFiles.filter((file) => file.indexVersion < 2)
    const v2Files = doneFiles.filter((file) => file.indexVersion >= 2)

    if (legacyFiles.length === 0) {
      const completedState: KnowledgeBaseRebuildState = {
        kbId,
        mode: 'upgrade-legacy',
        status: 'completed',
        targetEmbeddingModel: effectiveModel,
        processedFiles: 0,
        totalFiles: 0,
        processedChunks: 0,
        totalChunks: 0,
        startedAt: Date.now(),
        finishedAt: Date.now(),
      }
      if (!deletingKbIds.has(kbId)) {
        rebuildJobs.set(kbId, {
          state: completedState,
          abortController: new AbortController(),
          promise: Promise.resolve(),
        })
      }
      return cloneState(completedState)
    }

    const abortController = new AbortController()
    const state: KnowledgeBaseRebuildState = {
      kbId,
      mode: 'upgrade-legacy',
      status: 'running',
      targetEmbeddingModel: effectiveModel,
      processedFiles: 0,
      totalFiles: legacyFiles.length,
      processedChunks: 0,
      totalChunks: 0,
      startedAt: Date.now(),
    }

    const job: InternalRebuildJob = {
      state,
      abortController,
      promise: Promise.resolve(),
    }
    rebuildJobs.set(kbId, job)

    const stagingTable = allocateStagingTableName(kbId, current.vectorTable)

    job.promise = (async () => {
      let swapped = false
      try {
        const localParser = new LocalParser(kbId)
        const upgradePlans: Array<{
          file: DoneFileRow
          parents: KbBlockInput[]
          children: ChildChunk[]
        }> = []
        let totalChunks = 0

        for (const file of legacyFiles) {
          if (abortController.signal.aborted) {
            throw new Error('Rebuild cancelled by user')
          }
          let rawText = ''
          const shouldTryLocalReparse =
            !file.parsedRemotely && !file.mimeType.startsWith('image/') && (await isReadableRegularFile(file.filepath))
          if (shouldTryLocalReparse) {
            try {
              const parsedText = await localParser.parse(file.filepath, {
                fileId: file.id,
                filename: file.filename,
                mimeType: file.mimeType,
              })
              if (Buffer.byteLength(parsedText, 'utf8') > KNOWLEDGE_BASE_MAX_PARSED_CONTENT_SIZE) {
                log.warn(
                  `[REBUILD] Local re-parse exceeded max parsed content size for ${file.filename}, falling back to stored blocks`
                )
              } else {
                rawText = parsedText
              }
            } catch (parseError) {
              log.warn(
                `[REBUILD] Local re-parse failed for ${file.filename}, falling back to stored blocks:`,
                parseError
              )
            }
          }
          if (!rawText.trim()) {
            const existingBlocks = await listFileBlocks(file.id)
            rawText = joinLegacyChunkTexts(existingBlocks.map((block) => block.text))
          }
          if (Buffer.byteLength(rawText, 'utf8') > KNOWLEDGE_BASE_MAX_PARSED_CONTENT_SIZE) {
            throw new Error(KNOWLEDGE_BASE_PARSED_CONTENT_TOO_LARGE_ERROR)
          }
          if (!rawText.trim() && file.chunkCount > 0) {
            throw new Error(`Stored text blocks are missing for "${file.filename}". Please re-index the file first.`)
          }
          const chunked = rawText.trim()
            ? await buildAttachmentChunks(rawText, file.filename)
            : { parents: [], children: [] }
          const parents: KbBlockInput[] = chunked.parents.map((parent) => ({
            blockIndex: parent.parentOrder,
            sectionPath: parent.sectionPath,
            pageStart: parent.pageStart,
            pageEnd: parent.pageEnd,
            text: parent.text,
          }))
          const children = chunked.children
          upgradePlans.push({ file, parents, children })
          totalChunks += children.length
        }

        job.state.totalChunks = totalChunks

        const embedResult = await embedAndStoreFilePlans({
          stagingTable,
          embeddingModelString: effectiveModel,
          plans: upgradePlans.map(({ file, children }) => ({ file, children })),
          job,
        })
        let createdTable = embedResult.createdTable
        const vectorDimension = embedResult.vectorDimension

        if (abortController.signal.aborted) {
          throw new Error('Rebuild cancelled by user')
        }

        if (createdTable && v2Files.length > 0) {
          const oldDim = await getVectorTableDimension(current.vectorTable)
          if (oldDim !== null && vectorDimension !== null && oldDim === vectorDimension) {
            const db = getDatabase()
            await runSerializedWrite(async () => {
              for (const v2File of v2Files) {
                await db.execute({
                  sql: `INSERT OR REPLACE INTO "${stagingTable}" (vector_id, embedding, metadata)
                        SELECT vector_id, embedding, metadata
                        FROM "${current.vectorTable}"
                        WHERE json_extract(metadata, '$.fileId') = ?`,
                  args: [v2File.id],
                })
              }
            })
          } else {
            const v2Plans: Array<{ file: DoneFileRow; children: ChildChunk[] }> = []
            for (const v2File of v2Files) {
              if (abortController.signal.aborted) {
                throw new Error('Rebuild cancelled by user')
              }
              const children = await buildChildChunksForExistingBlocks(v2File)
              v2Plans.push({ file: v2File, children })
            }
            await embedAndStoreFilePlans({
              stagingTable,
              embeddingModelString: effectiveModel,
              plans: v2Plans,
              job,
              initialCreatedTable: createdTable,
              initialVectorDimension: vectorDimension,
              countProgress: false,
            })
            createdTable = true
          }
        }

        if (abortController.signal.aborted) {
          throw new Error('Rebuild cancelled by user')
        }

        let oldTableToDrop: string | null = null
        await withTransaction(async () => {
          const db = getDatabase()
          const kbCheck = await db.execute({
            sql: 'SELECT id, vector_table FROM knowledge_base WHERE id = ?',
            args: [kbId],
          })
          if (!kbCheck.rows[0]) {
            throw new Error(`Knowledge base ${kbId} was deleted during upgrade`)
          }
          oldTableToDrop = resolveVectorTableName(kbId, kbCheck.rows[0].vector_table)
          const nextTable = createdTable ? stagingTable : oldTableToDrop
          for (const plan of upgradePlans) {
            await replaceFileBlocks(kbId, plan.file.id, plan.parents, plan.file.filename)
            await db.execute({
              sql: 'UPDATE kb_file SET index_version = 2, chunk_count = ?, total_chunks = ? WHERE id = ?',
              args: [plan.children.length, plan.children.length, plan.file.id],
            })
          }
          if (createdTable) {
            await db.execute({
              sql: 'UPDATE knowledge_base SET vector_table = ? WHERE id = ?',
              args: [nextTable, kbId],
            })
            await db.execute({
              sql: `UPDATE kb_file SET chunk_count = 0, total_chunks = 0 WHERE kb_id = ? AND status != 'done'`,
              args: [kbId],
            })
          } else {
            const oldTableExists = await db.execute({
              sql: `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`,
              args: [oldTableToDrop],
            })
            if (oldTableExists.rows.length > 0) {
              for (const plan of upgradePlans) {
                await db.execute({
                  sql: `DELETE FROM "${oldTableToDrop}" WHERE json_extract(metadata, '$.fileId') = ?`,
                  args: [plan.file.id],
                })
              }
            }
          }
        })
        swapped = true

        if (createdTable && oldTableToDrop && oldTableToDrop !== stagingTable) {
          await dropVectorTable(oldTableToDrop).catch((error) => {
            log.warn(`[REBUILD] Failed to drop previous vector table ${oldTableToDrop}:`, error)
          })
        }

        job.state.status = 'completed'
        job.state.finishedAt = Date.now()
        log.info(`[REBUILD] Upgraded ${legacyFiles.length} legacy file(s) for kbId=${kbId} (${stagingTable})`)
      } catch (error) {
        if (!swapped) {
          await dropVectorTable(stagingTable).catch((dropError) => {
            log.warn(`[REBUILD] Failed to clean up staging table ${stagingTable}:`, dropError)
          })
        }
        if (abortController.signal.aborted) {
          job.state.status = 'cancelled'
          job.state.error = undefined
        } else {
          job.state.status = 'failed'
          job.state.error = error instanceof Error ? error.message : String(error)
          log.error(`[REBUILD] Failed to upgrade legacy index for kbId=${kbId}:`, error)
        }
        job.state.finishedAt = Date.now()
      }
    })()

    return cloneState(job.state)
  } finally {
    starting.finish()
  }
}
