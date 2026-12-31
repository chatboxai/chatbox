import { abortError, isAbortError, throwIfAborted } from '@chatbox/core/utils/abort'
import { formatSessionAsJson, openSessionChatExport } from '@chatbox/core/utils/chat-export'
import type { ExportChatFormat, ExportChatScope } from '@shared/types'
import { t } from 'i18next'
import { rendererApplication } from '@/app/renderer-application'
import {
  finalAnswerThreads,
  formatChatAsHtml,
  formatChatAsInteractiveHtml,
  formatChatAsMarkdown,
  formatChatAsTxt,
} from '@/lib/format-chat'
import { getLogger } from '@/lib/utils'
import platform from '@/platform'

const log = getLogger('chat-export')

interface ChatExportOptions {
  finalAnswersOnly?: boolean
  signal?: AbortSignal
  onProgress?: (messages: number) => void
  onSaving?: () => void
}

function source(sessionId: string, options?: ChatExportOptions) {
  return openSessionChatExport(platform.getSessionRowStore(), rendererApplication.sessions, sessionId, options)
}

export async function exportSessionJson(sessionId: string): Promise<string | null> {
  const read = await source(sessionId)
  return read ? formatSessionAsJson(read) : null
}

export async function exportSessionChat(
  sessionId: string,
  content: ExportChatScope | { threadId: string },
  format: ExportChatFormat,
  includeAllBranches = false,
  options: ChatExportOptions = {}
) {
  const start = performance.now()
  let stage = 'header'
  let messages = 0
  let headerMs = 0
  let savingStart: number | undefined
  let read: Awaited<ReturnType<typeof source>> = null
  const metrics = () => {
    const now = performance.now()
    const readMs = (read?.readingTimeMs ?? 0) + (read ? headerMs : now - start)
    return {
      format,
      includeAllBranches,
      stage,
      messages,
      readMs: Math.round(readMs),
      formatMs: Math.round(Math.max(0, (savingStart ?? now) - start - readMs)),
      saveMs: savingStart === undefined ? 0 : Math.round(now - savingStart),
    }
  }
  log.info('Chat export started', { format, includeAllBranches })
  try {
    read = await source(sessionId, {
      signal: options.signal,
      onProgress: (count) => {
        messages = count
        options.onProgress?.(count)
      },
    })
    headerMs = performance.now() - start
    if (!read) throw new Error(String(t('Conversation not found')))
    stage = 'format'
    const selection = typeof content === 'string' ? content === 'all_threads' : content
    const selected = read.formattedThreads(selection, includeAllBranches && format !== 'HTML')
    const threads = options.finalAnswersOnly ? finalAnswerThreads(selected) : selected
    const exported =
      format === 'Markdown'
        ? await formatChatAsMarkdown(read.header.name, threads)
        : format === 'TXT'
          ? await formatChatAsTxt(read.header.name, threads)
          : includeAllBranches
            ? await formatChatAsInteractiveHtml(read, selection, options.finalAnswersOnly)
            : await formatChatAsHtml(read.header.name, threads)
    stage = 'verify'
    await read.assertCurrent()
    throwIfAborted(options.signal)
    stage = 'save'
    savingStart = performance.now()
    options.onSaving?.()
    const extension = format === 'Markdown' ? 'md' : format.toLowerCase()
    await platform.exporter.exportTextFile(`${read.header.name}.${extension}`, exported)
    log.info('Chat export finished', metrics())
  } catch (cause) {
    const error = savingStart === undefined && options.signal?.aborted ? abortError(undefined) : cause
    if (isAbortError(error)) log.info('Chat export canceled', metrics())
    else log.error('Chat export failed', { ...metrics(), error: error instanceof Error ? error.name : 'unknown' })
    throw error
  }
}
