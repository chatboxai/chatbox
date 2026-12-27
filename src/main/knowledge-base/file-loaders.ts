import { setTimeout } from 'node:timers/promises'
import { kbSearchTerms } from '@chatbox/core/search/search-terms'
import { embedMany } from 'ai'
import {
  KNOWLEDGE_BASE_MAX_PARSED_CONTENT_SIZE,
  KNOWLEDGE_BASE_PARSED_CONTENT_TOO_LARGE_ERROR,
} from '../../shared/knowledge-base'
import { BaseError } from '../../shared/models/errors'
import { rerank } from '../../shared/models/rerank'
import { EMBEDDING_QUERY_PROVIDER_OPTIONS } from '../../shared/on-device-embedding'
import type {
  KnowledgeBaseFileFailedStage,
  KnowledgeBaseMatchSource,
  KnowledgeBaseSearchMode,
  KnowledgeBaseSearchResponse,
  KnowledgeBaseSearchResult,
} from '../../shared/types'
import type { DocumentParserConfig } from '../../shared/types/settings'
import { sentry } from '../adapters/sentry'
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
  checkProcessingTimeouts,
  deleteFileBlocks,
  executeSerializedWrite,
  getBlocksByCompositeKeys,
  getBlocksByFileIndices,
  getDatabase,
  getKnowledgeBaseVectorTable,
  getVectorStore,
  isFts5Available,
  listFileBlocks,
  replaceFileBlocks,
  resolveVectorTableName,
  runSerializedWrite,
  searchBlocksFts,
} from './db'
import { isExpectedKnowledgeBaseRerankError } from './error-reporting'
import { serializeKnowledgeBaseFileError } from './file-error'
import {
  createEmbeddingProviderFromModelString,
  createRerankProviderFromModelString,
  getEmbeddingProvider,
  getRerankProvider,
  resolveEffectiveEmbeddingModelString,
  resolveEffectiveRerankModelString,
} from './model-providers'
import { getEffectiveParserConfig, getFileParserType, type ParserFileMeta, parseFileWithRouter } from './parsers'
import { isKnowledgeBaseRebuilding } from './rebuild'

const log = getLogger('knowledge-base:file-loaders')

class KnowledgeBaseFileStageError extends Error {
  readonly stage: KnowledgeBaseFileFailedStage
  override readonly cause: unknown

  constructor(stage: KnowledgeBaseFileFailedStage, cause: unknown) {
    const message =
      cause instanceof Error
        ? cause.message
        : typeof cause === 'object' &&
            cause !== null &&
            'message' in cause &&
            typeof (cause as Record<string, unknown>).message === 'string'
          ? ((cause as Record<string, unknown>).message as string)
          : String(cause)
    super(message)
    this.name = 'KnowledgeBaseFileStageError'
    this.stage = stage
    this.cause = cause
  }
}

async function getFileProcessingState(fileId: number): Promise<'active' | 'paused' | 'deleted'> {
  const db = getDatabase()
  const statusCheck = await db.execute('SELECT status FROM kb_file WHERE id = ?', [fileId])
  if (statusCheck.rows.length === 0) {
    return 'deleted'
  }
  return statusCheck.rows[0]?.status === 'paused' ? 'paused' : 'active'
}

export async function deleteFileVectors(kbId: number, fileId: number): Promise<number> {
  return runSerializedWrite(async () => {
    const indexName = await getKnowledgeBaseVectorTable(kbId)
    const vectorDb = getLibSqlVectorClient(getVectorStore())
    const tableCheck = await vectorDb.execute({
      sql: `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`,
      args: [indexName],
    })
    if (tableCheck.rows.length === 0) {
      return 0
    }
    const deleteResult = await vectorDb.execute({
      sql: `DELETE FROM ${indexName} WHERE json_extract(metadata, '$.fileId') = ?`,
      args: [fileId],
    })
    return Number(deleteResult.rowsAffected || 0)
  })
}

async function parseFileContentWithRouter(
  filePath: string,
  fileMeta: ParserFileMeta,
  kbId: number,
  parserConfig: DocumentParserConfig
): Promise<string> {
  log.info(`[FILE] Parsing ${fileMeta.filename} with ${parserConfig.type} parser`)

  const result = await parseFileWithRouter(filePath, fileMeta, parserConfig, kbId)

  log.info(`[FILE] Parse completed for ${fileMeta.filename}, parser used: ${result.parserUsed}`)

  const parsedContentByteLength = Buffer.byteLength(result.content, 'utf8')
  if (parsedContentByteLength > KNOWLEDGE_BASE_MAX_PARSED_CONTENT_SIZE) {
    log.info(
      `[FILE] Parsed content too large: filename=${fileMeta.filename}, bytes=${parsedContentByteLength}, limit=${KNOWLEDGE_BASE_MAX_PARSED_CONTENT_SIZE}`
    )
    throw new Error(KNOWLEDGE_BASE_PARSED_CONTENT_TOO_LARGE_ERROR)
  }

  return result.content
}

export async function processFileWithMastra(
  filePath: string,
  fileMeta: { fileId: number; filename: string; mimeType: string },
  kbId: number,
  parserConfig: DocumentParserConfig,
  options?: { forceReparse?: boolean }
) {
  const startTime = Date.now()
  log.debug(
    `[FILE] Starting file processing: ${fileMeta.filename} (id=${fileMeta.fileId}, parser=${parserConfig.type})`
  )

  let currentStage: KnowledgeBaseFileFailedStage = 'parse'

  try {
    const db = getDatabase()

    const fileRecord = await db.execute(
      'SELECT chunk_count, total_chunks, status, index_version FROM kb_file WHERE id = ?',
      [fileMeta.fileId]
    )
    if (fileRecord.rows.length === 0) {
      await deleteFileVectors(kbId, fileMeta.fileId)
      await deleteFileBlocks(fileMeta.fileId)
      return
    }
    let currentChunkCount = (fileRecord.rows[0]?.chunk_count as number) || 0
    const currentTotalChunks = (fileRecord.rows[0]?.total_chunks as number) || 0
    const currentIndexVersion = Number(fileRecord.rows[0]?.index_version ?? 1)

    const existingBlocks = options?.forceReparse ? [] : await listFileBlocks(fileMeta.fileId)
    let allChildChunks: ChildChunk[]

    if (existingBlocks.length > 0) {
      const parents: ParentBlock[] = existingBlocks.map((block) => ({
        parentOrder: block.blockIndex,
        sectionPath: block.sectionPath,
        pageStart: block.pageStart,
        pageEnd: block.pageEnd,
        text: block.text,
        tokenEstimate: Math.ceil(block.text.length / 4),
        charCount: block.text.length,
      }))
      allChildChunks = await buildChildChunksFromParents(parents, fileMeta.filename)
    } else {
      if (currentChunkCount > 0 || currentIndexVersion < 2) {
        await deleteFileVectors(kbId, fileMeta.fileId)
        currentChunkCount = 0
        await executeSerializedWrite('UPDATE kb_file SET chunk_count = 0, total_chunks = 0 WHERE id = ?', [
          fileMeta.fileId,
        ])
      }

      const parserType = getFileParserType(filePath, parserConfig.type)
      await executeSerializedWrite('UPDATE kb_file SET parser_type = ?, parsed_remotely = ? WHERE id = ?', [
        parserType,
        parserType === 'local' ? 0 : 1,
        fileMeta.fileId,
      ])
      const content = await parseFileContentWithRouter(filePath, fileMeta, kbId, parserConfig)

      const stateAfterParse = await getFileProcessingState(fileMeta.fileId)
      if (stateAfterParse === 'deleted') {
        await deleteFileVectors(kbId, fileMeta.fileId)
        await deleteFileBlocks(fileMeta.fileId)
        return
      }
      if (stateAfterParse === 'paused') {
        return
      }

      const { parents, children } = await buildAttachmentChunks(content, fileMeta.filename)
      if (parents.length === 0 || children.length === 0) {
        if (parserConfig.type === 'chatbox-ai' || parserConfig.type === 'mineru') {
          await executeSerializedWrite(
            'UPDATE kb_file SET chunk_count = 0, total_chunks = 0, index_version = 2, status = ?, failed_stage = NULL, processing_started_at = NULL WHERE id = ?',
            ['done', fileMeta.fileId]
          )
        } else {
          throw new Error('No content extracted from file')
        }
        return
      }

      const stateBeforeBlocks = await getFileProcessingState(fileMeta.fileId)
      if (stateBeforeBlocks === 'deleted') {
        await deleteFileVectors(kbId, fileMeta.fileId)
        await deleteFileBlocks(fileMeta.fileId)
        return
      }
      if (stateBeforeBlocks === 'paused') {
        return
      }

      await replaceFileBlocks(
        kbId,
        fileMeta.fileId,
        parents.map((parent) => ({
          blockIndex: parent.parentOrder,
          sectionPath: parent.sectionPath,
          pageStart: parent.pageStart,
          pageEnd: parent.pageEnd,
          text: parent.text,
        })),
        fileMeta.filename
      )
      const stateAfterBlocks = await getFileProcessingState(fileMeta.fileId)
      if (stateAfterBlocks === 'deleted') {
        await deleteFileVectors(kbId, fileMeta.fileId)
        await deleteFileBlocks(fileMeta.fileId)
        return
      }
      await executeSerializedWrite('UPDATE kb_file SET index_version = 2 WHERE id = ?', [fileMeta.fileId])
      allChildChunks = children
    }

    if (currentTotalChunks === 0 || currentTotalChunks !== allChildChunks.length) {
      await executeSerializedWrite('UPDATE kb_file SET total_chunks = ? WHERE id = ?', [
        allChildChunks.length,
        fileMeta.fileId,
      ])
      log.debug(`[FILE] Recorded total chunks: ${allChildChunks.length} for file ${fileMeta.fileId}`)
    }

    log.debug(`[FILE] Processing progress: ${currentChunkCount}/${allChildChunks.length} chunks already processed`)

    if (currentChunkCount >= allChildChunks.length) {
      await executeSerializedWrite(
        'UPDATE kb_file SET status = ?, error = NULL, failed_stage = NULL, processing_started_at = NULL WHERE id = ? AND status = ?',
        ['done', fileMeta.fileId, 'processing']
      )
      log.info(`[FILE] File already fully processed: ${fileMeta.filename} (id=${fileMeta.fileId})`)
      return
    }

    const remainingChunks = allChildChunks.slice(currentChunkCount)
    log.debug(`[FILE] Processing remaining ${remainingChunks.length} chunks from index ${currentChunkCount}`)

    currentStage = 'embed'
    const embeddingInstance = await getEmbeddingProvider(kbId)
    const vectorStore = getVectorStore()
    const indexName = await getKnowledgeBaseVectorTable(kbId)
    const BATCH_SIZE = 50

    const stateBeforeFirstEmbed = await getFileProcessingState(fileMeta.fileId)
    if (stateBeforeFirstEmbed === 'deleted') {
      await deleteFileVectors(kbId, fileMeta.fileId)
      await deleteFileBlocks(fileMeta.fileId)
      return
    }
    if (stateBeforeFirstEmbed === 'paused') {
      return
    }

    const firstEmbeddedText = buildEmbeddedText({
      filename: fileMeta.filename,
      sectionPath: remainingChunks[0].sectionPath,
      pageStart: remainingChunks[0].pageStart,
      pageEnd: remainingChunks[0].pageEnd,
      text: remainingChunks[0].rawText,
    })
    const firstEmbedding = await embedManyWithRetry(embeddingInstance, [firstEmbeddedText], {
      onRetry: (attempt, maxRetries, error) => {
        log.warn(
          `[FILE] Retrying initial embedding for ${fileMeta.filename} (attempt ${attempt}/${maxRetries}): ${error instanceof Error ? error.message : String(error)}`
        )
      },
    })
    const firstVector = firstEmbedding.embeddings?.[0]
    if (!Array.isArray(firstVector) || firstVector.length === 0) {
      throw new Error('Embedding provider returned an empty vector')
    }
    const stateBeforeCreateTable = await getFileProcessingState(fileMeta.fileId)
    if (stateBeforeCreateTable === 'deleted') {
      await deleteFileVectors(kbId, fileMeta.fileId)
      await deleteFileBlocks(fileMeta.fileId)
      return
    }
    if (stateBeforeCreateTable === 'paused') {
      return
    }
    await runSerializedWrite(() => createVectorTable(getLibSqlVectorClient(vectorStore), indexName, firstVector.length))

    for (let i = 0; i < remainingChunks.length; i += BATCH_SIZE) {
      const stateBeforeBatch = await getFileProcessingState(fileMeta.fileId)
      if (stateBeforeBatch === 'deleted') {
        log.info(
          `[FILE] File deleted during processing; cleaning up vectors: ${fileMeta.filename} (id=${fileMeta.fileId})`
        )
        await deleteFileVectors(kbId, fileMeta.fileId)
        await deleteFileBlocks(fileMeta.fileId)
        return
      }
      if (stateBeforeBatch === 'paused') {
        log.info(`[FILE] File processing paused by user: ${fileMeta.filename} (id=${fileMeta.fileId})`)
        return
      }

      const batchChunks = remainingChunks.slice(i, i + BATCH_SIZE)
      const batchTexts = batchChunks.map((chunk) =>
        buildEmbeddedText({
          filename: fileMeta.filename,
          sectionPath: chunk.sectionPath,
          pageStart: chunk.pageStart,
          pageEnd: chunk.pageEnd,
          text: chunk.rawText,
        })
      )

      const batchNumber = Math.floor(i / BATCH_SIZE) + 1
      const totalBatches = Math.ceil(remainingChunks.length / BATCH_SIZE)
      log.debug(`[FILE] Processing batch ${batchNumber}/${totalBatches}, chunks: ${batchTexts.length}`)

      let embeddings: number[][]
      if (i === 0) {
        embeddings = [firstVector]
        if (batchTexts.length > 1) {
          const restResult = await embedManyWithRetry(embeddingInstance, batchTexts.slice(1), {
            onRetry: (attempt, maxRetries, error) => {
              log.warn(
                `[FILE] Retrying embedding batch ${batchNumber}/${totalBatches} for ${fileMeta.filename} (attempt ${attempt}/${maxRetries}): ${error instanceof Error ? error.message : String(error)}`
              )
            },
          })
          embeddings.push(...(restResult.embeddings ?? []))
        }
      } else {
        const embeddingResult = await embedManyWithRetry(embeddingInstance, batchTexts, {
          onRetry: (attempt, maxRetries, error) => {
            log.warn(
              `[FILE] Retrying embedding batch ${batchNumber}/${totalBatches} for ${fileMeta.filename} (attempt ${attempt}/${maxRetries}): ${error instanceof Error ? error.message : String(error)}`
            )
          },
        })
        embeddings = embeddingResult.embeddings ?? []
      }

      if (embeddings.length !== batchTexts.length) {
        throw new Error(`Embedding batch failed: expected ${batchTexts.length}, got ${embeddings.length}`)
      }

      const stateBeforeUpsert = await getFileProcessingState(fileMeta.fileId)
      if (stateBeforeUpsert === 'deleted') {
        log.info(
          `[FILE] File deleted before vector upsert; cleaning up vectors: ${fileMeta.filename} (id=${fileMeta.fileId})`
        )
        await deleteFileVectors(kbId, fileMeta.fileId)
        await deleteFileBlocks(fileMeta.fileId)
        return
      }
      if (stateBeforeUpsert === 'paused') {
        log.info(`[FILE] File paused before vector upsert: ${fileMeta.filename} (id=${fileMeta.fileId})`)
        return
      }

      log.debug(`[FILE] Storing batch ${batchNumber}/${totalBatches} to vector store`)
      await runSerializedWrite(() =>
        vectorStore.upsert({
          indexName,
          ids: batchChunks.map((chunk) => `${fileMeta.fileId}_${chunk.chunkOrder}`),
          vectors: embeddings,
          metadata: batchChunks.map((chunk) => ({
            text: chunk.rawText,
            fileId: fileMeta.fileId,
            filename: fileMeta.filename,
            mimeType: fileMeta.mimeType,
            chunkIndex: chunk.parentOrder,
            childOrder: chunk.chunkOrder,
            sectionPath: chunk.sectionPath,
            pageStart: chunk.pageStart,
            pageEnd: chunk.pageEnd,
          })),
        })
      )

      const stateAfterUpsert = await getFileProcessingState(fileMeta.fileId)
      if (stateAfterUpsert === 'deleted') {
        await deleteFileVectors(kbId, fileMeta.fileId)
        await deleteFileBlocks(fileMeta.fileId)
        return
      }

      const newChunkCount = currentChunkCount + i + batchChunks.length
      await executeSerializedWrite(
        'UPDATE kb_file SET chunk_count = ?, processing_started_at = CURRENT_TIMESTAMP WHERE id = ?',
        [newChunkCount, fileMeta.fileId]
      )

      log.debug(`[FILE] Updated chunk count to ${newChunkCount} for file ${fileMeta.fileId}`)

      if (i + BATCH_SIZE < remainingChunks.length) {
        await setTimeout(100)
      }
    }

    const stateBeforeDone = await getFileProcessingState(fileMeta.fileId)
    if (stateBeforeDone === 'deleted') {
      await deleteFileVectors(kbId, fileMeta.fileId)
      await deleteFileBlocks(fileMeta.fileId)
      return
    }
    if (stateBeforeDone === 'paused') {
      return
    }

    const duration = Date.now() - startTime
    log.info(
      `[FILE] File processed successfully: ${fileMeta.filename} (id=${fileMeta.fileId}), total chunks: ${allChildChunks.length}, duration: ${duration}ms`
    )
    await executeSerializedWrite(
      'UPDATE kb_file SET status = ?, error = NULL, failed_stage = NULL, processing_started_at = NULL WHERE id = ? AND status = ?',
      ['done', fileMeta.fileId, 'processing']
    )
  } catch (error: unknown) {
    const errMsg =
      error instanceof Error
        ? error.message
        : typeof error === 'object' &&
            error !== null &&
            'message' in error &&
            typeof (error as Record<string, unknown>).message === 'string'
          ? ((error as Record<string, unknown>).message as string)
          : String(error)
    const duration = Date.now() - startTime
    log.error(`[FILE] File processing failed after ${duration}ms: ${fileMeta.filename} (id=${fileMeta.fileId})`, error)

    let operation = currentStage === 'embed' ? 'generate_embeddings' : 'file_processing'
    if (errMsg.includes('parse')) {
      operation = 'file_parsing'
    } else if (errMsg.includes('chunk')) {
      operation = 'document_chunking'
    } else if (errMsg.includes('embedding')) {
      operation = 'generate_embeddings'
    } else if (errMsg.includes('store') || errMsg.includes('vector')) {
      operation = 'vector_storage'
    } else if (errMsg.includes('vision') || errMsg.includes('OCR') || errMsg.includes('image')) {
      operation = 'image_ocr_processing'
    }

    sentry.withScope((scope) => {
      scope.setTag('component', 'knowledge-base-file')
      scope.setTag('operation', operation)
      scope.setExtra('fileId', fileMeta.fileId)
      scope.setExtra('filename', fileMeta.filename)
      scope.setExtra('mimeType', fileMeta.mimeType)
      scope.setExtra('kbId', kbId)
      scope.setExtra('failedStage', currentStage)
      scope.setExtra('duration', duration)
      scope.setExtra('filePath', filePath)
      sentry.captureException(error)
    })

    throw new KnowledgeBaseFileStageError(currentStage, error)
  }
}

export async function processPendingFiles() {
  try {
    // First check for timed out processing files
    await checkProcessingTimeouts()

    const db = getDatabase()
    // Query pending files with their KB's parser config
    const rs = await db.execute(
      `
      SELECT f.*, kb.document_parser as kb_document_parser
      FROM kb_file f
      JOIN knowledge_base kb ON f.kb_id = kb.id
      WHERE f.status = ?
    `,
      ['pending']
    )

    if (rs.rows.length === 0) {
      return
    }

    log.debug(`[FILE] Processing ${rs.rows.length} pending files`)

    for (const file of rs.rows) {
      if (isKnowledgeBaseRebuilding(Number(file.kb_id))) {
        continue
      }
      const useRemoteParsing = Boolean(file.use_remote_parsing)

      // Parse KB parser config
      let kbParserConfig: DocumentParserConfig | undefined
      if (file.kb_document_parser) {
        try {
          kbParserConfig = JSON.parse(file.kb_document_parser as string)
        } catch {
          log.warn(`[FILE] Failed to parse KB document_parser config for file ${file.id}`)
        }
      }

      // Get effective parser config
      // When useRemoteParsing is true (user clicked "Retry with server parsing"), force use Chatbox AI parser
      // This overrides the KB's configured parser to ensure server parsing is used
      const effectiveParserConfig: DocumentParserConfig = useRemoteParsing
        ? { type: 'chatbox-ai' }
        : getEffectiveParserConfig(kbParserConfig)

      try {
        log.debug(
          `[FILE] Processing file: ${file.filename} (id=${file.id}, parser=${effectiveParserConfig.type}, useRemoteParsing=${useRemoteParsing})`
        )

        const claimed = await runSerializedWrite(async () => {
          if (isKnowledgeBaseRebuilding(Number(file.kb_id))) {
            return false
          }
          const claimRes = await db.execute({
            sql: 'UPDATE kb_file SET status = ?, error = NULL, failed_stage = NULL, processing_started_at = CURRENT_TIMESTAMP, use_remote_parsing = 0 WHERE id = ? AND status = ?',
            args: ['processing', file.id as number, 'pending'],
          })
          return (claimRes.rowsAffected || 0) > 0
        })
        if (!claimed) {
          continue
        }

        await processFileWithMastra(
          file.filepath as string,
          { fileId: file.id as number, filename: file.filename as string, mimeType: file.mime_type as string },
          file.kb_id as number,
          effectiveParserConfig,
          { forceReparse: useRemoteParsing }
        )
      } catch (err: unknown) {
        log.error(`[FILE] File processing failed: ${file.filename} (id=${file.id})`, err)
        const failedStage: KnowledgeBaseFileFailedStage =
          err instanceof KnowledgeBaseFileStageError ? err.stage : 'parse'
        const rawCause = err instanceof KnowledgeBaseFileStageError ? err.cause : err
        const rawErrorMessage =
          err instanceof KnowledgeBaseFileStageError
            ? err.message
            : rawCause instanceof Error
              ? rawCause.message
              : String(rawCause)
        const requestId =
          failedStage === 'parse' && effectiveParserConfig.type === 'chatbox-ai' && rawCause instanceof BaseError
            ? rawCause.requestId
            : undefined
        const errorMessage = serializeKnowledgeBaseFileError(rawErrorMessage, requestId)
        const currentState = await getFileProcessingState(Number(file.id))
        if (currentState !== 'deleted') {
          await executeSerializedWrite(
            'UPDATE kb_file SET status = ?, error = ?, failed_stage = ?, processing_started_at = NULL WHERE id = ?',
            ['failed', errorMessage, failedStage, file.id as number]
          )
        } else {
          await deleteFileVectors(Number(file.kb_id), Number(file.id))
          await deleteFileBlocks(Number(file.id))
        }

        sentry.withScope((scope) => {
          scope.setTag('component', 'knowledge-base-file')
          scope.setTag('operation', 'individual_file_processing')
          scope.setExtra('fileId', file.id)
          scope.setExtra('filename', file.filename)
          scope.setExtra('kbId', file.kb_id)
          scope.setExtra('failedStage', failedStage)
          scope.setExtra('parserType', effectiveParserConfig.type)
          sentry.captureException(rawCause)
        })
      }
    }
  } catch (error: unknown) {
    log.error('[FILE] Failed to process pending files:', error)
    sentry.withScope((scope) => {
      scope.setTag('component', 'knowledge-base-file')
      scope.setTag('operation', 'process_pending_files')
      sentry.captureException(error)
    })
  }
}

// Periodic polling
export async function startWorkerLoop() {
  log.info('[FILE] Starting worker loop')

  while (true) {
    try {
      await processPendingFiles()
    } catch (e: unknown) {
      log.error('[FILE] Worker loop error:', e)
      sentry.withScope((scope) => {
        scope.setTag('component', 'knowledge-base-file')
        scope.setTag('operation', 'worker_loop')
        sentry.captureException(e)
      })

      // Wait before retrying to prevent rapid error loops
      await setTimeout(10000) // 10 seconds
    }
    await setTimeout(3000) // Poll every 3 seconds
  }
}

const RRF_K = 60
const VECTOR_RECALL_TOP_K = 40
const FTS_RECALL_TOP_K = 40
const FUSED_CANDIDATE_TOP_K = 20
const RERANKED_FINAL_TOP_K = 5
const DEFAULT_FINAL_TOP_K = 8

interface SearchCandidate {
  key: string
  kbId: number
  kbName: string
  fileId: number
  chunkIndex: number
  rrfScore: number
  hasVector: boolean
  hasBm25: boolean
  matchedSnippet?: string
  fallbackFilename?: string
  fallbackMimeType?: string
  fallbackText?: string
  fallbackSectionPath?: string
  fallbackPageStart?: number
  fallbackPageEnd?: number
}

interface SearchKnowledgeBasesOptions {
  fileIds?: number[]
  mode?: KnowledgeBaseSearchMode
  limit?: number
}

function extractMatchedSnippet(text: string, query: string, maxLength = 240): string | undefined {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (!normalized) {
    return undefined
  }
  if (normalized.length <= maxLength) {
    return normalized
  }
  const lower = normalized.toLowerCase()
  const terms = [...new Set(kbSearchTerms(query))].sort((a, b) => b.length - a.length)
  let matchIndex = -1
  for (const term of terms) {
    const idx = lower.indexOf(term)
    if (idx !== -1) {
      matchIndex = idx
      break
    }
  }
  if (matchIndex === -1) {
    return `${normalized.slice(0, maxLength)}...`
  }
  const lead = Math.floor(maxLength / 3)
  const start = Math.max(0, matchIndex - lead)
  const end = Math.min(normalized.length, start + maxLength)
  const prefix = start > 0 ? '...' : ''
  const suffix = end < normalized.length ? '...' : ''
  return `${prefix}${normalized.slice(start, end)}${suffix}`
}

export async function searchKnowledgeBases(
  kbIds: number[],
  query: string,
  options?: SearchKnowledgeBasesOptions
): Promise<KnowledgeBaseSearchResponse> {
  const uniqueKbIds = [...new Set(kbIds.filter((id) => Number.isInteger(id) && id > 0))]
  if (uniqueKbIds.length === 0 || !query.trim()) {
    return { results: [] }
  }

  const mode: KnowledgeBaseSearchMode = options?.mode ?? 'hybrid'
  const hasExplicitFileFilter = options?.fileIds !== undefined
  const fileIds = options?.fileIds?.filter((id) => Number.isInteger(id) && id > 0)
  if (hasExplicitFileFilter && (!fileIds || fileIds.length === 0)) {
    return { results: [] }
  }
  const fileIdSet = fileIds && fileIds.length > 0 ? new Set(fileIds) : undefined

  try {
    const db = getDatabase()
    const placeholders = uniqueKbIds.map(() => '?').join(',')
    const kbRows = (
      await db.execute({
        sql: `SELECT id, name, embedding_model, rerank_model, vector_table FROM knowledge_base WHERE id IN (${placeholders})`,
        args: uniqueKbIds,
      })
    ).rows

    if (kbRows.length === 0) {
      return { results: [] }
    }

    const kbInfos = kbRows.map((row) => {
      const storedEmbedding = row.embedding_model ? String(row.embedding_model) : undefined
      const storedRerank = row.rerank_model ? String(row.rerank_model) : undefined
      const id = Number(row.id)
      const embeddingModel = resolveEffectiveEmbeddingModelString(storedEmbedding)
      return {
        id,
        name: String(row.name ?? ''),
        embeddingModel,
        rerankModel: resolveEffectiveRerankModelString(storedRerank, embeddingModel),
        vectorTable: resolveVectorTableName(id, row.vector_table),
      }
    })
    const kbNameById = new Map(kbInfos.map((info) => [info.id, info.name]))
    const validKbIds = kbInfos.map((info) => info.id)

    const candidates = new Map<string, SearchCandidate>()
    const upsertCandidate = (
      kbId: number,
      fileId: number,
      chunkIndex: number,
      rank: number,
      channel: 'vector' | 'bm25',
      extra?: Partial<SearchCandidate>
    ) => {
      const key = `${kbId}:${fileId}:${chunkIndex}`
      const scoreDelta = 1 / (RRF_K + rank)
      const existing = candidates.get(key)
      if (existing) {
        existing.rrfScore += scoreDelta
        if (channel === 'vector') existing.hasVector = true
        if (channel === 'bm25') existing.hasBm25 = true
        if (!existing.matchedSnippet && extra?.matchedSnippet) existing.matchedSnippet = extra.matchedSnippet
        if (!existing.fallbackText && extra?.fallbackText) existing.fallbackText = extra.fallbackText
        if (!existing.fallbackFilename && extra?.fallbackFilename) existing.fallbackFilename = extra.fallbackFilename
        if (!existing.fallbackMimeType && extra?.fallbackMimeType) existing.fallbackMimeType = extra.fallbackMimeType
        if (!existing.fallbackSectionPath && extra?.fallbackSectionPath)
          existing.fallbackSectionPath = extra.fallbackSectionPath
        if (existing.fallbackPageStart === undefined && extra?.fallbackPageStart !== undefined)
          existing.fallbackPageStart = extra.fallbackPageStart
        if (existing.fallbackPageEnd === undefined && extra?.fallbackPageEnd !== undefined)
          existing.fallbackPageEnd = extra.fallbackPageEnd
        return
      }
      candidates.set(key, {
        key,
        kbId,
        kbName: kbNameById.get(kbId) ?? '',
        fileId,
        chunkIndex,
        rrfScore: scoreDelta,
        hasVector: channel === 'vector',
        hasBm25: channel === 'bm25',
        ...extra,
      })
    }

    let vectorKbsAttempted = 0
    let vectorKbsFailed = 0
    let lastVectorError: unknown

    if (mode !== 'keyword') {
      const vectorStore = getVectorStore()
      const vectorClient = getLibSqlVectorClient(vectorStore)
      const groupsByModel = new Map<string, typeof kbInfos>()
      for (const info of kbInfos) {
        const modelKey = info.embeddingModel ?? `__kb_${info.id}`
        const list = groupsByModel.get(modelKey) ?? []
        list.push(info)
        groupsByModel.set(modelKey, list)
      }

      for (const [modelKey, groupKbs] of groupsByModel.entries()) {
        let queryVector: number[]
        try {
          const embeddingInstance =
            !modelKey.startsWith('__kb_') && typeof createEmbeddingProviderFromModelString === 'function'
              ? await createEmbeddingProviderFromModelString(modelKey)
              : await getEmbeddingProvider(groupKbs[0].id)
          const embedding = await embedMany({
            model: embeddingInstance,
            values: [query],
            providerOptions: EMBEDDING_QUERY_PROVIDER_OPTIONS,
            maxRetries: 0,
          })
          const vector = embedding.embeddings?.[0]
          if (!Array.isArray(vector) || vector.length === 0) {
            throw new Error('Embedding provider returned an empty vector for search query')
          }
          queryVector = vector
        } catch (embedError) {
          vectorKbsAttempted += groupKbs.length
          vectorKbsFailed += groupKbs.length
          lastVectorError = embedError
          log.warn(`[FILE] Query embedding failed for model group ${modelKey}:`, embedError)
          continue
        }

        const groupVectorParents = new Map<
          string,
          {
            kbId: number
            fileId: number
            chunkIndex: number
            score: number
            extra: Partial<SearchCandidate>
          }
        >()

        for (const kb of groupKbs) {
          vectorKbsAttempted += 1
          try {
            const rawHits = await runSerializedWrite(async () => {
              const current = await vectorClient.execute({
                sql: `SELECT embedding_model FROM knowledge_base WHERE id = ?
                      AND EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?)`,
                args: [kb.id, kb.vectorTable],
              })
              if (!current.rows.length) return []
              const model = resolveEffectiveEmbeddingModelString(String(current.rows[0].embedding_model ?? ''))
              if (model !== kb.embeddingModel) {
                throw new Error('Embedding model changed during knowledge base search')
              }
              return vectorStore.query({
                indexName: kb.vectorTable,
                queryVector,
                topK: VECTOR_RECALL_TOP_K,
                ...(fileIds && fileIds.length > 0 ? { filter: { fileId: { $in: fileIds } } } : {}),
              })
            })

            for (const hit of rawHits) {
              const fileId = Number(hit.metadata?.fileId)
              const chunkIndex = Number(hit.metadata?.chunkIndex)
              if (!Number.isFinite(fileId) || !Number.isFinite(chunkIndex)) {
                continue
              }
              if (fileIdSet && !fileIdSet.has(fileId)) {
                continue
              }
              const compositeKey = `${kb.id}:${fileId}:${chunkIndex}`
              const hitScore = typeof hit.score === 'number' && Number.isFinite(hit.score) ? hit.score : 0
              const existing = groupVectorParents.get(compositeKey)
              if (!existing || hitScore > existing.score) {
                groupVectorParents.set(compositeKey, {
                  kbId: kb.id,
                  fileId,
                  chunkIndex,
                  score: hitScore,
                  extra: {
                    matchedSnippet: typeof hit.metadata?.text === 'string' ? hit.metadata.text : undefined,
                    fallbackFilename: typeof hit.metadata?.filename === 'string' ? hit.metadata.filename : undefined,
                    fallbackMimeType: typeof hit.metadata?.mimeType === 'string' ? hit.metadata.mimeType : undefined,
                    fallbackText: typeof hit.metadata?.text === 'string' ? hit.metadata.text : undefined,
                    fallbackSectionPath:
                      typeof hit.metadata?.sectionPath === 'string' ? hit.metadata.sectionPath : undefined,
                    fallbackPageStart: typeof hit.metadata?.pageStart === 'number' ? hit.metadata.pageStart : undefined,
                    fallbackPageEnd: typeof hit.metadata?.pageEnd === 'number' ? hit.metadata.pageEnd : undefined,
                  },
                })
              }
            }
          } catch (kbVectorError) {
            vectorKbsFailed += 1
            lastVectorError = kbVectorError
            log.warn(`[FILE] Vector search failed for kbId=${kb.id}:`, kbVectorError)
          }
        }

        const sortedGroupParents = [...groupVectorParents.values()]
          .sort((a, b) => b.score - a.score)
          .slice(0, VECTOR_RECALL_TOP_K)
        sortedGroupParents.forEach((item, index) => {
          upsertCandidate(item.kbId, item.fileId, item.chunkIndex, index + 1, 'vector', item.extra)
        })
      }
    }

    const canRunBm25 = mode !== 'semantic' && isFts5Available()
    let bm25HitsCount = 0
    let bm25Failed = false
    let lastBm25Error: unknown
    if (mode === 'keyword' && !isFts5Available()) {
      throw new Error('Keyword search is unavailable on this database build')
    }
    if (canRunBm25) {
      try {
        const ftsHits = await searchBlocksFts(validKbIds, query, {
          fileIds,
          limit: FTS_RECALL_TOP_K,
        })
        bm25HitsCount = ftsHits.length
        ftsHits.forEach((hit, index) => {
          upsertCandidate(hit.kbId, hit.fileId, hit.blockIndex, index + 1, 'bm25')
        })
      } catch (ftsError) {
        bm25Failed = true
        lastBm25Error = ftsError
        log.warn('[FILE] FTS5 search failed:', ftsError)
      }
    }

    if (mode === 'keyword' && bm25Failed) {
      throw lastBm25Error ?? new Error('Knowledge base keyword search failed')
    }
    const allVectorFailed = mode !== 'keyword' && vectorKbsAttempted > 0 && vectorKbsFailed === vectorKbsAttempted
    if (mode === 'semantic' && allVectorFailed) {
      throw lastVectorError ?? new Error('Knowledge base vector search failed')
    }
    if (mode === 'hybrid' && allVectorFailed && (!canRunBm25 || bm25Failed)) {
      throw lastVectorError ?? lastBm25Error ?? new Error('Knowledge base search failed')
    }
    const degradedToKeyword = allVectorFailed && canRunBm25 && !bm25Failed

    const rankedCandidates = [...candidates.values()]
      .sort((a, b) => b.rrfScore - a.rrfScore)
      .slice(0, FUSED_CANDIDATE_TOP_K)

    if (rankedCandidates.length === 0) {
      return { results: [], ...(degradedToKeyword ? { degradedToKeyword: true } : {}) }
    }

    const storedBlocks = await getBlocksByCompositeKeys(
      rankedCandidates.map((candidate) => ({
        kbId: candidate.kbId,
        fileId: candidate.fileId,
        chunkIndex: candidate.chunkIndex,
      }))
    ).catch(() => [])
    const blockByKey = new Map(
      storedBlocks.map((block) => [`${block.kbId}:${block.fileId}:${block.chunkIndex}`, block])
    )

    const fallbackFileIds = [...new Set(rankedCandidates.filter((c) => !blockByKey.has(c.key)).map((c) => c.fileId))]
    let existingFallbackFileIds = new Set<number>()
    if (fallbackFileIds.length > 0) {
      const filePlaceholders = fallbackFileIds.map(() => '?').join(',')
      const fileRows = await db.execute({
        sql: `SELECT id FROM kb_file WHERE id IN (${filePlaceholders})`,
        args: fallbackFileIds,
      })
      existingFallbackFileIds = new Set(fileRows.rows.map((row) => Number(row.id)))
    }

    const hydrated: KnowledgeBaseSearchResult[] = []
    for (const candidate of rankedCandidates) {
      const block = blockByKey.get(candidate.key)
      if (!block && !existingFallbackFileIds.has(candidate.fileId)) {
        continue
      }
      const text = block?.text ?? candidate.fallbackText
      if (!text) {
        continue
      }
      const matchSource: KnowledgeBaseMatchSource =
        candidate.hasVector && candidate.hasBm25 ? 'hybrid' : candidate.hasVector ? 'semantic' : 'keyword'
      const matchedSnippet = candidate.matchedSnippet ?? extractMatchedSnippet(text, query)
      hydrated.push({
        id: candidate.key,
        score: candidate.rrfScore,
        fileId: candidate.fileId,
        filename: block?.filename || candidate.fallbackFilename || '',
        mimeType: block?.mimeType || candidate.fallbackMimeType || '',
        chunkIndex: candidate.chunkIndex,
        kbId: candidate.kbId,
        kbName: block?.kbName || candidate.kbName,
        sectionPath: block?.sectionPath ?? candidate.fallbackSectionPath,
        pageStart: block?.pageStart ?? candidate.fallbackPageStart,
        pageEnd: block?.pageEnd ?? candidate.fallbackPageEnd,
        matchSource,
        matchedSnippet,
        text,
      })
    }

    const requestedLimit =
      options?.limit !== undefined && Number.isFinite(options.limit)
        ? Math.max(1, Math.min(Math.floor(options.limit), 20))
        : undefined
    const rerankedTopK = requestedLimit ?? RERANKED_FINAL_TOP_K
    const defaultTopK = requestedLimit ?? DEFAULT_FINAL_TOP_K

    const distinctRerankModels = new Set(kbInfos.map((info) => info.rerankModel || ''))
    const sharedRerankModel = distinctRerankModels.size === 1 ? [...distinctRerankModels][0] : ''
    if (sharedRerankModel && hydrated.length > 0) {
      try {
        const rerankInstance =
          kbInfos.length === 1
            ? await getRerankProvider(kbInfos[0].id)
            : await createRerankProviderFromModelString(sharedRerankModel)
        if (rerankInstance) {
          const reranked = await rerank(
            hydrated.map((item) => ({
              id: String(item.id),
              score: item.score,
              metadata: item as unknown as Record<string, unknown>,
            })),
            query,
            rerankInstance,
            { topK: rerankedTopK }
          )
          return {
            results: reranked.map((item) => ({
              ...(item.result.metadata as unknown as KnowledgeBaseSearchResult),
              score: item.score,
            })),
            ...(degradedToKeyword ? { degradedToKeyword: true } : {}),
          }
        }
      } catch (e) {
        const expectedRerankError = isExpectedKnowledgeBaseRerankError(e)
        const logMessage = `[FILE] Failed to rerank: kbIds=${validKbIds.join(',')}, queryLength=${query.length}`
        if (expectedRerankError) {
          log.warn(logMessage, e)
        } else {
          log.error(logMessage, e)
          sentry.withScope((scope) => {
            scope.setTag('component', 'knowledge-base-file')
            scope.setTag('operation', 'rerank')
            scope.setExtra('kbIds', validKbIds.join(','))
            scope.setExtra('queryLength', query.length)
            sentry.captureException(e)
          })
        }
      }
    }

    log.debug(
      `[FILE] Hybrid search completed: kbIds=${validKbIds.join(',')}, mode=${mode}, bm25Hits=${bm25HitsCount}, final=${Math.min(hydrated.length, defaultTopK)}`
    )

    return {
      results: hydrated.slice(0, defaultTopK),
      ...(degradedToKeyword ? { degradedToKeyword: true } : {}),
    }
  } catch (e) {
    log.error(`[FILE] Failed to search: kbIds=${uniqueKbIds.join(',')}, queryLength=${query.length}`, e)

    sentry.withScope((scope) => {
      scope.setTag('component', 'knowledge-base-file')
      scope.setTag('operation', 'search_knowledge_base')
      scope.setExtra('kbIds', uniqueKbIds.join(','))
      scope.setExtra('queryLength', query.length)
      sentry.captureException(e)
    })

    throw new Error(`Failed to search knowledge base (ids: ${uniqueKbIds.join(',')}). Please try again later.`)
  }
}

export async function searchKnowledgeBase(
  kbId: number,
  query: string,
  options?: SearchKnowledgeBasesOptions
): Promise<KnowledgeBaseSearchResult[]> {
  const response = await searchKnowledgeBases([kbId], query, options)
  return response.results
}

export async function readChunks(kbId: number, chunks: { fileId: number; chunkIndex: number }[]) {
  try {
    log.debug(`[FILE] Reading chunks: kbId=${kbId}, chunks=${chunks.length}`)

    if (!chunks || chunks.length === 0) {
      return []
    }

    const fromBlocks = await getBlocksByFileIndices(kbId, chunks)
    const blockMap = new Map(
      fromBlocks.map((block) => [
        `${block.fileId}:${block.chunkIndex}`,
        {
          fileId: block.fileId,
          filename: block.filename,
          chunkIndex: block.chunkIndex,
          sectionPath: block.sectionPath,
          pageStart: block.pageStart,
          pageEnd: block.pageEnd,
          text: block.text,
        },
      ])
    )

    const missingChunks = chunks.filter((chunk) => !blockMap.has(`${chunk.fileId}:${chunk.chunkIndex}`))
    if (missingChunks.length > 0) {
      const indexName = await getKnowledgeBaseVectorTable(kbId)
      const vectorClient = getLibSqlVectorClient(getVectorStore())
      const tableCheck = await vectorClient.execute({
        sql: `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`,
        args: [indexName],
      })
      if (tableCheck.rows.length > 0) {
        const valuePlaceholders = missingChunks.map(() => '(?,?)').join(',')
        const condition = `(json_extract(metadata, '$.fileId'), json_extract(metadata, '$.chunkIndex')) IN (${valuePlaceholders})`
        const args = missingChunks.flatMap((c) => [c.fileId, c.chunkIndex])
        const queryResult = await vectorClient.execute({
          sql: `SELECT metadata FROM ${indexName} WHERE ${condition}`,
          args,
        })
        for (const row of queryResult.rows) {
          if (typeof row.metadata !== 'string') {
            continue
          }
          try {
            const metadata = JSON.parse(row.metadata) as Record<string, unknown>
            const fileId = Number(metadata.fileId)
            const chunkIndex = Number(metadata.chunkIndex)
            if (!Number.isFinite(fileId) || !Number.isFinite(chunkIndex)) {
              continue
            }
            const key = `${fileId}:${chunkIndex}`
            if (!blockMap.has(key)) {
              blockMap.set(key, {
                fileId,
                filename: String(metadata.filename ?? ''),
                chunkIndex,
                sectionPath: typeof metadata.sectionPath === 'string' ? metadata.sectionPath : undefined,
                pageStart: typeof metadata.pageStart === 'number' ? metadata.pageStart : undefined,
                pageEnd: typeof metadata.pageEnd === 'number' ? metadata.pageEnd : undefined,
                text: String(metadata.text ?? ''),
              })
            }
          } catch {}
        }
      }
    }

    const results: Array<{
      fileId: number
      filename: string
      chunkIndex: number
      sectionPath?: string
      pageStart?: number
      pageEnd?: number
      text: string
    }> = []
    for (const chunk of chunks) {
      const found = blockMap.get(`${chunk.fileId}:${chunk.chunkIndex}`)
      if (found) {
        results.push(found)
      }
    }

    return results
  } catch (sqlErr: unknown) {
    log.error(`[FILE] Single SQL query failed:`, sqlErr)
    sentry.withScope((scope) => {
      scope.setTag('component', 'knowledge-base-file')
      scope.setTag('operation', 'read_chunks')
      scope.setExtra('kbId', kbId)
      scope.setExtra('chunkCount', chunks.length)
      sentry.captureException(sqlErr)
    })
    throw sqlErr
  }
}
