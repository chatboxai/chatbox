import { fitLines, getToolOutputBudget, type ToolOutputBudget } from '@chatbox/core/generation/tool-output-budget'
import { buildKbCitationMarkdown } from '@chatbox/core/knowledge-base/citations'
import { validatedToolSchema } from '@chatbox/core/mcp/schema'
import {
  KNOWLEDGE_BASE_COMMANDS,
  KNOWLEDGE_BASE_TOOL_NAME,
  type KnowledgeBaseCommand,
  knowledgeBaseCommandOf,
} from '@shared/tools/knowledge-base'
import type { KnowledgeBaseFileOutlineSection, KnowledgeBaseMatchSource, KnowledgeBaseSearchMode } from '@shared/types'
import type { ToolSet } from 'ai'
import platform from '@/platform'
import { asRecord, contentOrErrorText, toTextModelOutput } from './model-output'

const PREVIEW_FILE_COUNT = 50
const LIST_PAGE_SIZE = 50
const DEFAULT_READ_CHUNKS = 5
const MAX_READ_CHUNKS = 20
const CITATION_GUIDANCE = `Use list and outline to locate sources. If you do not already have a Citation link for the exact passage, call read or search to get its Citation link before citing it. Cite supporting passages inline by copying the returned Citation link verbatim.
If a knowledge base citation does not open its excerpt, call read or search again and use the returned Citation link. If no link is returned, say so. Never invent or alter a kb: link. Never substitute a local path, a file:// link, or an ordinary URL for a knowledge base citation.`

export interface KnowledgeBaseRef {
  id: number
  name: string
}

interface KnowledgeBaseToolInput {
  command: KnowledgeBaseCommand
  query?: string
  mode?: KnowledgeBaseSearchMode
  kbIds?: number[]
  kbId?: number
  fileIds?: number[]
  fileId?: number
  chunkIndex?: number
  count?: number
  page?: number
}

/** Search also reaches files still being indexed, whose chunks are only partly available. */
interface KnowledgeBaseFileState {
  status: string
  indexedChunks: number
  totalChunks: number
  readableBlocks?: number
}

export interface KnowledgeBaseSearchOutput {
  results: Array<{
    kbId?: number
    kbName?: string
    fileId: number
    filename: string
    chunkIndex: number
    file?: KnowledgeBaseFileState
    score: number
    text: string
    sectionPath?: string
    pageStart?: number
    pageEnd?: number
    matchSource?: KnowledgeBaseMatchSource
    matchedSnippet?: string
  }>
  multiKb?: true
  degradedToKeyword?: true
  omittedResults?: number
  shortened?: true
}

export interface KnowledgeBaseReadOutput {
  kbId?: number
  kbName?: string
  fileId: number
  filename: string
  file: KnowledgeBaseFileState
  chunks: Array<{
    chunkIndex: number
    text: string
    sectionPath?: string
    pageStart?: number
    pageEnd?: number
  }>
  limitReached?: true
  shortened?: true
}

export interface KnowledgeBaseListOutput {
  page: number
  hasMore: boolean
  multiKb?: true
  files: Array<{ kbId?: number; kbName?: string; id: number; filename: string; chunkCount: number }>
}

export interface KnowledgeBaseOutlineOutput {
  kbId?: number
  kbName?: string
  fileId: number
  filename: string
  totalBlocks: number
  sections: KnowledgeBaseFileOutlineSection[]
  omittedSections?: number
}

type KnowledgeBaseToolOutput =
  | KnowledgeBaseSearchOutput
  | KnowledgeBaseReadOutput
  | KnowledgeBaseListOutput
  | KnowledgeBaseOutlineOutput
  | { error: string }

function chunkRange(chunks: number): string {
  return chunks > 0 ? `${chunks} chunks, 0–${chunks - 1}` : 'no chunks'
}

function describeFile(file: KnowledgeBaseFileState): string {
  if (file.status === 'done') return chunkRange(file.indexedChunks)
  const total = file.totalChunks > 0 ? ` of ${file.totalChunks}` : ''
  return `status ${file.status}, only ${file.indexedChunks}${total} chunks indexed`
}

function fileState(meta: {
  status: string
  chunkCount: number
  totalChunks: number
  readableBlocks?: number
}): KnowledgeBaseFileState {
  return {
    status: meta.status,
    indexedChunks: meta.chunkCount,
    totalChunks: meta.totalChunks,
    ...(meta.readableBlocks !== undefined ? { readableBlocks: meta.readableBlocks } : {}),
  }
}

function formatPageRange(pageStart?: number, pageEnd?: number): string | undefined {
  if (pageStart === undefined) return undefined
  if (pageEnd !== undefined && pageEnd !== pageStart) return `Pages ${pageStart}-${pageEnd}`
  return `Page ${pageStart}`
}

function formatSearch(output: KnowledgeBaseSearchOutput): string {
  if (output.results.length === 0) {
    return output.degradedToKeyword
      ? 'No results found.\n\n[Note: Semantic search was temporarily unavailable; keyword search returned no matches.]'
      : 'No results found.'
  }
  const notes = [
    output.shortened ? 'the text of result 1 was shortened.' : '',
    output.omittedResults
      ? `${output.omittedResults} more results were omitted; search again with a narrower query to see them, or read nearby chunks of the files shown.`
      : '',
  ].filter(Boolean)
  const limit = notes.length > 0 ? `\n\n[Output limit reached: ${notes.join(' ')}]` : ''
  const degraded = output.degradedToKeyword
    ? '\n\n[Note: Semantic search was temporarily unavailable; results are from keyword search only.]'
    : ''
  const renderResult = (result: KnowledgeBaseSearchOutput['results'][number], index: number) =>
    formatResult(result, index, Boolean(output.multiKb))
  return `${output.results.map(renderResult).join('\n\n')}${limit}${degraded}`
}

function formatResult(result: KnowledgeBaseSearchOutput['results'][number], index: number, showKb = false): string {
  const file = result.file ? ` (file has ${describeFile(result.file)})` : ''
  const pageRange = formatPageRange(result.pageStart, result.pageEnd)
  const citation = buildKbCitationMarkdown(result.filename, {
    kbId: result.kbId,
    fileId: result.fileId,
    chunkIndex: result.chunkIndex,
  })
  const lines = [
    `Result ${index + 1}`,
    ...(showKb && result.kbName
      ? [`Knowledge Base: ${result.kbName}${result.kbId ? ` (ID ${result.kbId})` : ''}`]
      : []),
    `Source: ${result.filename}`,
    `File ID: ${result.fileId}`,
    `Chunk: ${result.chunkIndex}${file}`,
    ...(result.sectionPath ? [`Section: ${result.sectionPath}`] : []),
    ...(pageRange ? [`Location: ${pageRange}`] : []),
    `Score: ${result.score.toFixed(3)}`,
    `Citation: ${citation}`,
    'Text:',
    result.text,
  ]
  return lines.join('\n')
}

function formatChunk(
  chunk: {
    chunkIndex: number
    text: string
    sectionPath?: string
    pageStart?: number
    pageEnd?: number
  },
  fileMeta?: { kbId?: number; fileId: number; filename: string }
): string {
  const pageRange = formatPageRange(chunk.pageStart, chunk.pageEnd)
  const meta = [chunk.sectionPath, pageRange].filter(Boolean).join(' | ')
  const heading = meta ? `[Chunk ${chunk.chunkIndex} | ${meta}]` : `[Chunk ${chunk.chunkIndex}]`
  const citation = fileMeta
    ? ` Citation: ${buildKbCitationMarkdown(fileMeta.filename, {
        kbId: fileMeta.kbId,
        fileId: fileMeta.fileId,
        chunkIndex: chunk.chunkIndex,
      })}`
    : ''
  return `${heading}${citation}\n${chunk.text}`
}

function formatRead(output: KnowledgeBaseReadOutput): string {
  const first = output.chunks[0]?.chunkIndex
  const last = output.chunks[output.chunks.length - 1]?.chunkIndex
  const header = `File: ${output.filename} (ID ${output.fileId}, ${describeFile(output.file)})`
  if (first === undefined || last === undefined) return `${header}\nNo chunks found in the requested range.`
  const body = output.chunks
    .map((chunk) => formatChunk(chunk, { kbId: output.kbId, fileId: output.fileId, filename: output.filename }))
    .join('\n\n')
  const limit = output.shortened
    ? `\n\n[Output limit reached: chunk ${last} was shortened; the rest of it cannot be read through this tool.]`
    : output.limitReached
      ? '\n\n[Output limit reached before the requested count.]'
      : ''
  const readableLimit = Math.max(output.file.indexedChunks, output.file.readableBlocks ?? 0)
  const next =
    last < readableLimit - 1
      ? `\n\n[Next chunk: ${last + 1}]`
      : output.file.status === 'done'
        ? '\n\n[End of file]'
        : `\n\n[End of the indexed chunks. The rest of the file is not indexed (status ${output.file.status}).]`
  return `${header}\nShowing chunks ${first}–${last}\n\n${body}${limit}${next}`
}

function formatList(output: KnowledgeBaseListOutput): string {
  const files = output.files.map((file) => {
    const kbTag = output.multiKb && file.kbName ? ` [${file.kbName}, KB ${file.kbId}]` : ''
    return `- ID ${file.id}: ${file.filename}${kbTag} (${file.chunkCount} chunks)`
  })
  const lines = files.length > 0 ? files : ['No files on this page.']
  if (output.hasMore) lines.push(`More files: list page ${output.page + 1}.`)
  return lines.join('\n')
}

function formatOutlineSection(section: KnowledgeBaseFileOutlineSection): string {
  const range =
    section.startBlock === section.endBlock
      ? `chunk ${section.startBlock}`
      : `chunks ${section.startBlock}–${section.endBlock}`
  const pageRange = formatPageRange(section.pageStart, section.pageEnd)
  const suffix = pageRange ? `${range}, ${pageRange}` : range
  return `- ${section.sectionPath} (${suffix})`
}

function formatOutline(output: KnowledgeBaseOutlineOutput): string {
  const header = `File: ${output.filename} (ID ${output.fileId}, ${chunkRange(output.totalBlocks)})`
  if (output.totalBlocks === 0) {
    return `${header}\nNo chunks available yet.`
  }
  if (output.sections.length === 0) {
    return `${header}\nNo section headings detected. Use read from chunk 0 to browse and get Citation links.`
  }
  const lines = output.sections.map(formatOutlineSection)
  const omitted = output.omittedSections
    ? `\n\n[Output limit reached: ${output.omittedSections} more sections were omitted.]`
    : ''
  return `${header}\nSections:\n${lines.join('\n')}${omitted}\n\nCall read on the relevant chunk to get its Citation link before citing it.`
}

function formatOutput(command: KnowledgeBaseCommand | undefined, output: unknown): string {
  const record = asRecord(output)
  if (!record || typeof record.error === 'string') return contentOrErrorText(output)
  if (command === 'read') return formatRead(record as unknown as KnowledgeBaseReadOutput)
  if (command === 'list') return formatList(record as unknown as KnowledgeBaseListOutput)
  if (command === 'outline') return formatOutline(record as unknown as KnowledgeBaseOutlineOutput)
  return formatSearch(record as unknown as KnowledgeBaseSearchOutput)
}

/**
 * The leading items whose rendered blocks fit the budget. When not even the first fits, it keeps the head of
 * its text, which each block renders last.
 */
function fitBlocks<T extends { text: string }>(
  items: T[],
  render: (item: T, index: number) => string,
  budget: ToolOutputBudget
): { kept: T[]; shortened: boolean } {
  const blocks = items.map(render)
  const spacedBlocks = blocks.map((block, index) => (index > 0 ? `\n${block}` : block))
  const fitted = fitLines(spacedBlocks, budget)
  if (fitted.length !== 1 || fitted[0] === blocks[0]) return { kept: items.slice(0, fitted.length), shortened: false }
  const headLength = blocks[0].length - items[0].text.length
  return {
    kept: [{ ...items[0], text: items[0].text.slice(0, Math.max(0, fitted[0].length - headLength)) }],
    shortened: true,
  }
}

async function search(
  knowledgeBases: KnowledgeBaseRef[],
  input: KnowledgeBaseToolInput,
  budget: ToolOutputBudget
): Promise<KnowledgeBaseToolOutput> {
  if (!input.query?.trim()) return { error: 'The search command needs a query.' }
  const attachedById = new Map(knowledgeBases.map((kb) => [kb.id, kb]))
  let targetKbIds = knowledgeBases.map((kb) => kb.id)
  if (input.kbIds !== undefined) {
    const unauthorized = [...new Set(input.kbIds.filter((id) => !attachedById.has(id)))]
    if (unauthorized.length > 0) {
      return {
        error: `Knowledge base ID(s) ${unauthorized.join(', ')} are not attached to this conversation.`,
      }
    }
    const requested = [...new Set(input.kbIds)]
    if (requested.length === 0) {
      return { error: 'None of the requested knowledge base IDs are attached to this conversation.' }
    }
    targetKbIds = requested
  }

  const controller = platform.getKnowledgeBaseController()
  const searchOptions =
    input.mode !== undefined || input.fileIds !== undefined
      ? {
          ...(input.mode ? { mode: input.mode } : {}),
          ...(input.fileIds !== undefined ? { fileIds: input.fileIds } : {}),
        }
      : undefined
  let hits: Awaited<ReturnType<typeof controller.search>>
  let degradedToKeyword = false
  if (typeof controller.searchMultiple === 'function') {
    const response = await controller.searchMultiple(targetKbIds, input.query, searchOptions)
    hits = response.results
    degradedToKeyword = Boolean(response.degradedToKeyword)
  } else {
    const perKbHits = await Promise.all(
      targetKbIds.map((kbId) =>
        (searchOptions
          ? controller.search(kbId, input.query as string, searchOptions)
          : controller.search(kbId, input.query as string)
        ).then((items) =>
          items.map((item) => ({
            ...item,
            kbId: item.kbId ?? kbId,
            kbName: item.kbName ?? attachedById.get(kbId)?.name,
          }))
        )
      )
    )
    hits = perKbHits.flat().sort((a, b) => b.score - a.score)
  }

  const fileIdsByKb = new Map<number, Set<number>>()
  for (const hit of hits) {
    const ownerKbId = hit.kbId ?? targetKbIds[0]
    const set = fileIdsByKb.get(ownerKbId) ?? new Set<number>()
    set.add(hit.fileId)
    fileIdsByKb.set(ownerKbId, set)
  }
  const filesByKey = new Map<string, KnowledgeBaseFileState>()
  await Promise.all(
    [...fileIdsByKb.entries()].map(async ([kbId, fileIdSet]) => {
      const metas = await controller.getFilesMeta(kbId, [...fileIdSet]).catch(() => [])
      for (const meta of metas) {
        filesByKey.set(`${kbId}:${Number(meta.id)}`, fileState(meta))
      }
    })
  )

  const multiKb = knowledgeBases.length > 1
  const results = hits.map((hit) => {
    const kbId = hit.kbId ?? targetKbIds[0]
    const kbName = hit.kbName ?? attachedById.get(kbId)?.name
    return {
      ...(kbId !== undefined ? { kbId } : {}),
      ...(kbName ? { kbName } : {}),
      fileId: hit.fileId,
      filename: hit.filename,
      chunkIndex: hit.chunkIndex,
      file: filesByKey.get(`${kbId}:${Number(hit.fileId)}`),
      score: hit.score,
      text: hit.text,
      ...(hit.sectionPath ? { sectionPath: hit.sectionPath } : {}),
      ...(hit.pageStart !== undefined ? { pageStart: hit.pageStart } : {}),
      ...(hit.pageEnd !== undefined ? { pageEnd: hit.pageEnd } : {}),
      ...(hit.matchSource ? { matchSource: hit.matchSource } : {}),
      ...(hit.matchedSnippet ? { matchedSnippet: hit.matchedSnippet } : {}),
    }
  })
  const { kept, shortened } = fitBlocks(results, (item, index) => formatResult(item, index, multiKb), budget)
  return {
    results: kept,
    ...(multiKb ? { multiKb: true } : {}),
    ...(kept.length < results.length ? { omittedResults: results.length - kept.length } : {}),
    ...(shortened ? { shortened: true } : {}),
    ...(degradedToKeyword ? { degradedToKeyword: true } : {}),
  }
}

async function resolveFileMetaAcrossKbs(
  knowledgeBases: KnowledgeBaseRef[],
  fileId: number,
  preferredKbId?: number
): Promise<
  | {
      kb: KnowledgeBaseRef
      meta: Awaited<ReturnType<ReturnType<typeof platform.getKnowledgeBaseController>['getFilesMeta']>>[number]
    }
  | { error: string }
> {
  const controller = platform.getKnowledgeBaseController()
  const candidates =
    preferredKbId !== undefined ? knowledgeBases.filter((kb) => kb.id === preferredKbId) : knowledgeBases
  if (preferredKbId !== undefined && candidates.length === 0) {
    return { error: `Knowledge base ${preferredKbId} is not attached to this conversation.` }
  }
  let lastError: unknown
  let succeededCount = 0
  for (const kb of candidates) {
    try {
      const [meta] = await controller.getFilesMeta(kb.id, [fileId])
      succeededCount += 1
      if (meta) {
        return { kb, meta }
      }
    } catch (error) {
      lastError = error
    }
  }
  if (succeededCount === 0 && lastError !== undefined) {
    throw lastError
  }
  return {
    error:
      preferredKbId !== undefined
        ? `No file with ID ${fileId} in knowledge base ${preferredKbId}.`
        : `No file with ID ${fileId} in ${knowledgeBases.length > 1 ? 'the attached knowledge bases' : 'this knowledge base'}.`,
  }
}

async function read(
  knowledgeBases: KnowledgeBaseRef[],
  input: KnowledgeBaseToolInput,
  budget: ToolOutputBudget
): Promise<KnowledgeBaseToolOutput> {
  if (input.fileId === undefined || input.fileId <= 0) return { error: 'The read command needs a valid fileId.' }
  const resolved = await resolveFileMetaAcrossKbs(knowledgeBases, input.fileId, input.kbId)
  if ('error' in resolved) return resolved
  const { kb, meta } = resolved
  const controller = platform.getKnowledgeBaseController()
  const start = input.chunkIndex ?? 0
  const file = fileState(meta)
  const readableLimit = Math.max(file.indexedChunks, file.readableBlocks ?? 0)
  if (start >= readableLimit) {
    return { error: `Chunk ${start} is not available: ${meta.filename} has ${describeFile(file)}.` }
  }
  const end = Math.min(start + (input.count ?? DEFAULT_READ_CHUNKS), readableLimit)
  const requested = Array.from({ length: end - start }, (_, offset) => ({
    fileId: input.fileId as number,
    chunkIndex: start + offset,
  }))
  const chunks = await controller.readFileChunks(kb.id, requested)
  const { kept, shortened } = fitBlocks(
    chunks.map((chunk) => ({
      chunkIndex: chunk.chunkIndex,
      text: chunk.text,
      ...(chunk.sectionPath ? { sectionPath: chunk.sectionPath } : {}),
      ...(chunk.pageStart !== undefined ? { pageStart: chunk.pageStart } : {}),
      ...(chunk.pageEnd !== undefined ? { pageEnd: chunk.pageEnd } : {}),
    })),
    (chunk) => formatChunk(chunk, { kbId: kb.id, fileId: input.fileId as number, filename: meta.filename }),
    budget
  )
  return {
    kbId: kb.id,
    kbName: kb.name,
    fileId: input.fileId,
    filename: meta.filename,
    file,
    chunks: kept,
    ...(kept.length < chunks.length ? { limitReached: true } : {}),
    ...(shortened ? { shortened: true } : {}),
  }
}

async function outline(
  knowledgeBases: KnowledgeBaseRef[],
  fileId: number | undefined,
  preferredKbId: number | undefined,
  budget: ToolOutputBudget
): Promise<KnowledgeBaseToolOutput> {
  if (fileId === undefined || fileId <= 0) return { error: 'The outline command needs a valid fileId.' }
  const controller = platform.getKnowledgeBaseController()
  const candidates =
    preferredKbId !== undefined ? knowledgeBases.filter((kb) => kb.id === preferredKbId) : knowledgeBases
  if (preferredKbId !== undefined && candidates.length === 0) {
    return { error: `Knowledge base ${preferredKbId} is not attached to this conversation.` }
  }
  let matchedKb: KnowledgeBaseRef | undefined
  let result: Awaited<ReturnType<typeof controller.getFileOutline>> = null
  let lastError: unknown
  let succeededCount = 0
  for (const kb of candidates) {
    try {
      const found = await controller.getFileOutline(kb.id, fileId)
      succeededCount += 1
      if (found) {
        matchedKb = kb
        result = found
        break
      }
    } catch (error) {
      lastError = error
    }
  }
  if (succeededCount === 0 && lastError !== undefined) {
    throw lastError
  }
  if (!result || !matchedKb) {
    return {
      error:
        preferredKbId !== undefined
          ? `No file with ID ${fileId} in knowledge base ${preferredKbId}.`
          : `No file with ID ${fileId} in ${knowledgeBases.length > 1 ? 'the attached knowledge bases' : 'this knowledge base'}.`,
    }
  }
  const formattedLines = result.sections.map(formatOutlineSection)
  const fitted = fitLines(formattedLines, budget)
  const keptSections = result.sections.slice(0, fitted.length)
  return {
    kbId: matchedKb.id,
    kbName: matchedKb.name,
    fileId: result.fileId,
    filename: result.filename,
    totalBlocks: result.totalBlocks,
    sections: keptSections,
    ...(keptSections.length < result.sections.length
      ? { omittedSections: result.sections.length - keptSections.length }
      : {}),
  }
}

async function list(
  knowledgeBases: KnowledgeBaseRef[],
  page = 0,
  preferredKbId?: number
): Promise<KnowledgeBaseToolOutput> {
  const controller = platform.getKnowledgeBaseController()
  const targets = preferredKbId !== undefined ? knowledgeBases.filter((kb) => kb.id === preferredKbId) : knowledgeBases
  if (preferredKbId !== undefined && targets.length === 0) {
    return { error: `Knowledge base ${preferredKbId} is not attached to this conversation.` }
  }
  if (targets.length === 1) {
    const kb = targets[0]
    const files = await controller.listFilesPaginated(kb.id, page * LIST_PAGE_SIZE, LIST_PAGE_SIZE)
    return {
      page,
      hasMore: files.length === LIST_PAGE_SIZE,
      files: files
        .filter((file) => file.status === 'done')
        .map((file) => ({
          kbId: kb.id,
          kbName: kb.name,
          id: file.id,
          filename: file.filename,
          chunkCount: file.block_count ?? file.chunk_count ?? 0,
        })),
    }
  }

  const perKbLimit = Math.max(1, Math.floor(LIST_PAGE_SIZE / targets.length))
  let lastError: unknown
  let succeededCount = 0
  const perKbResults = await Promise.all(
    targets.map(async (kb) => {
      try {
        const files = await controller.listFilesPaginated(kb.id, page * perKbLimit, perKbLimit)
        succeededCount += 1
        return { kb, files }
      } catch (error) {
        lastError = error
        return { kb, files: [] }
      }
    })
  )
  if (succeededCount === 0 && lastError !== undefined) {
    throw lastError
  }
  const hasMore = perKbResults.some(({ files }) => files.length === perKbLimit)
  const files = perKbResults.flatMap(({ kb, files: kbFiles }) =>
    kbFiles
      .filter((file) => file.status === 'done')
      .map((file) => ({
        kbId: kb.id,
        kbName: kb.name,
        id: file.id,
        filename: file.filename,
        chunkCount: file.block_count ?? file.chunk_count ?? 0,
      }))
  )
  return {
    page,
    hasMore,
    multiKb: true,
    files,
  }
}

async function describeTool(knowledgeBases: KnowledgeBaseRef[]): Promise<string> {
  const controller = platform.getKnowledgeBaseController()
  if (knowledgeBases.length === 1) {
    const kb = knowledgeBases[0]
    const files = await controller.listFilesPaginated(kb.id, 0, PREVIEW_FILE_COUNT)
    const doneFiles = files.filter((file) => file.status === 'done')
    const fileList =
      doneFiles.length > 0 ? doneFiles.map((file) => `- "${file.filename}"`).join('\n') : '(No files available yet)'
    const more = files.length === PREVIEW_FILE_COUNT ? '\nMore files may exist; the list command shows them all.' : ''
    return `Search and read the "${kb.name}" knowledge base attached to this conversation. It contains:
${fileList}${more}
Commands:
- search: hybrid (semantic + keyword) search for query. Optionally pass mode ("hybrid", "semantic", or "keyword") or fileIds to restrict search. Results carry their file ID, chunk index, section path, and page range.
- read: consecutive chunks of fileId from chunkIndex (default 0), count chunks at a time (default ${DEFAULT_READ_CHUNKS}). Use it for the text around a search hit or to read a file in order.
- outline: section headings and chunk ranges of fileId, useful for navigating long structured documents. Optionally pass kbId.
- list: files with their IDs, ${LIST_PAGE_SIZE} per page.
Search when the user's question relates to these documents; answer greetings, small talk and unrelated questions directly. For follow-ups on the same topic, reuse earlier results, and search again when the topic shifts or they no longer cover the question.
${CITATION_GUIDANCE}`
  }

  const perKbPreview = Math.max(5, Math.floor(PREVIEW_FILE_COUNT / knowledgeBases.length))
  const sections = await Promise.all(
    knowledgeBases.map(async (kb) => {
      const files = await controller.listFilesPaginated(kb.id, 0, perKbPreview).catch(() => [])
      const doneFiles = files.filter((file) => file.status === 'done')
      const fileLines =
        doneFiles.length > 0
          ? doneFiles.map((file) => `  - "${file.filename}"`).join('\n')
          : '  (No files available yet)'
      const more = files.length === perKbPreview ? '\n  (More files may exist; use list to browse all.)' : ''
      return `- "${kb.name}" (KB ID ${kb.id}):\n${fileLines}${more}`
    })
  )

  return `Search and read the ${knowledgeBases.length} knowledge bases attached to this conversation:
${sections.join('\n')}
Commands:
- search: hybrid (semantic + keyword) search across all attached knowledge bases. Optionally pass kbIds to narrow to specific knowledge bases, fileIds to restrict files, or mode ("hybrid", "semantic", or "keyword"). Results carry their knowledge base, file ID, chunk index, section path, and page range.
- read: consecutive chunks of fileId from chunkIndex (default 0), count chunks at a time (default ${DEFAULT_READ_CHUNKS}). Optionally pass kbId.
- outline: section headings and chunk ranges of fileId, useful for navigating long structured documents. Optionally pass kbId.
- list: files with their IDs across attached knowledge bases (or a specific kbId), ${LIST_PAGE_SIZE} per page.
Search when the user's question relates to these documents; answer greetings, small talk and unrelated questions directly. For follow-ups on the same topic, reuse earlier results, and search again when the topic shifts or they no longer cover the question.
${CITATION_GUIDANCE}`
}

async function resolveActiveKnowledgeBases(input: KnowledgeBaseRef[]): Promise<KnowledgeBaseRef[]> {
  const deduped: KnowledgeBaseRef[] = []
  const seen = new Set<number>()
  for (const kb of input) {
    if (!Number.isInteger(kb.id) || kb.id <= 0 || seen.has(kb.id)) {
      continue
    }
    seen.add(kb.id)
    deduped.push({ id: kb.id, name: kb.name })
  }
  if (deduped.length === 0) {
    return []
  }
  const controller = platform.getKnowledgeBaseController()
  if (typeof controller.list !== 'function') {
    return deduped
  }
  const existing = await controller.list().catch(() => null)
  if (!Array.isArray(existing)) {
    return deduped
  }
  const liveById = new Map(existing.map((kb) => [kb.id, kb]))
  return deduped
    .filter((kb) => liveById.has(kb.id))
    .map((kb) => ({ id: kb.id, name: liveById.get(kb.id)?.name ?? kb.name }))
}

export async function getToolSet(knowledgeBasesInput: KnowledgeBaseRef[]): Promise<{ tools: ToolSet }> {
  const knowledgeBases = await resolveActiveKnowledgeBases(knowledgeBasesInput)
  if (knowledgeBases.length === 0) {
    return { tools: {} }
  }
  const tool: ToolSet[string] = {
    description: await describeTool(knowledgeBases),
    inputSchema: validatedToolSchema({
      type: 'object',
      properties: {
        command: { type: 'string', enum: [...KNOWLEDGE_BASE_COMMANDS] },
        query: {
          type: 'string',
          description: 'search: the question or keywords to search for.',
        },
        mode: {
          type: 'string',
          enum: ['hybrid', 'semantic', 'keyword'],
          description: 'search: optional retrieval mode (default hybrid).',
        },
        kbIds: {
          type: 'array',
          items: { type: 'integer', minimum: 1 },
          description: 'search: optional list of attached knowledge base IDs to restrict search.',
        },
        kbId: {
          type: 'integer',
          minimum: 1,
          description: 'read/outline/list: optional attached knowledge base ID.',
        },
        fileIds: {
          type: 'array',
          items: { type: 'integer', minimum: 1 },
          description: 'search: optional list of file IDs to restrict search.',
        },
        fileId: { type: 'integer', minimum: 1, description: 'read/outline: file ID from search or list.' },
        chunkIndex: { type: 'integer', minimum: 0, description: 'read: first chunk, starting from 0.' },
        count: { type: 'integer', minimum: 1, maximum: MAX_READ_CHUNKS, description: 'read: number of chunks.' },
        page: { type: 'integer', minimum: 0, description: 'list: page, starting from 0.' },
      },
      required: ['command'],
      additionalProperties: false,
    }),
    execute: (rawInput, executionOptions) => {
      const input = rawInput as KnowledgeBaseToolInput
      if (input.command === 'read') return read(knowledgeBases, input, getToolOutputBudget(executionOptions))
      if (input.command === 'list') return list(knowledgeBases, input.page, input.kbId)
      if (input.command === 'outline') {
        return outline(knowledgeBases, input.fileId, input.kbId, getToolOutputBudget(executionOptions))
      }
      return search(knowledgeBases, input, getToolOutputBudget(executionOptions))
    },
    toModelOutput: (options: { toolCallId: string; input: unknown; output: unknown }) =>
      toTextModelOutput((output) => formatOutput(knowledgeBaseCommandOf(options.input), output))(options),
  }
  return { tools: { [KNOWLEDGE_BASE_TOOL_NAME]: tool } }
}
