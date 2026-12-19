import { getMessageText } from '@shared/utils/message'
import { SessionRowConflictError } from '../../ports/session-row-store'
import type { SessionSearchRepositoryPort, SessionSearchWindowRequest } from '../../ports/session-search-source'
import { isActionAvailableInMode, resolveSessionMode } from '../../session/mode-policy'
import type { Message, MessageContentToolCallPart, SessionHeader, SessionMetaPage } from '../../types'

function escapeSearchInput(input: string): string {
  return input.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&')
}

export interface SessionSearchPort extends SessionSearchRepositoryPort {
  listSessionsMetaPage(cursor: number, limit?: number): Promise<SessionMetaPage>
}

export interface SessionSearchHit {
  sessionId: string
  sessionName: string
  messageId?: string
  preview: string
  toolCallId?: string
  toolName?: string
  outputOffset?: number
}

export interface SessionSearchResult {
  hits: SessionSearchHit[]
  limitReached: boolean
  failedSessionIds: string[]
}

export interface SessionSearchOptions {
  sessionId?: string
  hideSystemPromptMessage?: boolean | ((header: SessionHeader) => boolean)
  conversationOnly?: boolean
  matchAllTerms?: boolean
  includeSessionTitle?: boolean
  excludeMessageId?: string
  toolRecords?: { readOutput(part: MessageContentToolCallPart, signal?: AbortSignal): Promise<string | null> }
  limit?: number
  signal?: AbortSignal
  onProgress?(result: SessionSearchResult): void
}

function checkAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new Error('Search canceled')
}

function toolValueText(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return String(value)
  }
}

function previewAt(text: string, index: number): string {
  const start = Math.max(0, index - 80)
  const end = Math.min(text.length, start + 320)
  return `${start ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ')}${end < text.length ? '…' : ''}`
}

/**
 * Searches current selected paths in bounded batches, newest first. Each batch
 * releases the command queue; candidates are rechecked before publication.
 */
export class SessionSearchService {
  constructor(
    private readonly sessions: SessionSearchPort,
    private readonly yieldControl: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, 0))
  ) {}

  async search(query: string, options: SessionSearchOptions = {}): Promise<SessionSearchResult> {
    const normalizedQuery = query.trim()
    const limit = options.limit ?? 50
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError('Invalid search result limit')
    if (normalizedQuery.length > 2000) throw new RangeError('Search query is too long')
    const hits: SessionSearchHit[] = []
    const failedSessionIds = new Set<string>()
    const snapshot = (pending: readonly SessionSearchHit[] = []): SessionSearchResult => ({
      hits: [...hits, ...pending],
      limitReached: hits.length + pending.length >= limit,
      failedSessionIds: [...failedSessionIds],
    })
    checkAborted(options.signal)
    if (!normalizedQuery) return snapshot()
    const terms = options.matchAllTerms ? normalizedQuery.split(/\s+/) : [normalizedQuery]
    const [firstMatcher, ...otherMatchers] = terms.map((term) => new RegExp(escapeSearchInput(term), 'i'))
    const findMatch = (value: string): number | undefined => {
      const index = value.search(firstMatcher)
      if (index >= 0 && otherMatchers.every((matcher) => matcher.test(value))) return index
    }
    options.onProgress?.(snapshot())

    const searchSession = async (sessionId: string): Promise<void> => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const pending: SessionSearchHit[] = []
        try {
          checkAborted(options.signal)
          const initial = await this.sessions.readSessionSearchCandidates({
            sessionId,
            messageIds: [],
            signal: options.signal,
          })
          checkAborted(options.signal)
          if (!initial) return
          const visible = (role: Message['role'], hasBackgroundTask: boolean, header: SessionHeader) => {
            const hidesPrompt =
              (typeof options.hideSystemPromptMessage === 'function'
                ? options.hideSystemPromptMessage(header)
                : Boolean(options.hideSystemPromptMessage)) ||
              !isActionAvailableInMode('session-system-prompt', resolveSessionMode(header.settings?.agentMode?.value))
            return (
              !(hidesPrompt && role === 'system') &&
              !(options.conversationOnly && (hasBackgroundTask || (role !== 'user' && role !== 'assistant')))
            )
          }
          const matchMessage = async (
            message: Message,
            header: SessionHeader,
            maxHits: number,
            toolCallId?: string
          ): Promise<SessionSearchHit[]> => {
            checkAborted(options.signal)
            if (message.id === options.excludeMessageId) return []
            if (!visible(message.role, Boolean(message.backgroundTask), header)) return []
            const base = { sessionId, sessionName: header.name, messageId: message.id }
            if (!options.toolRecords) {
              const text = getMessageText(message)
              const match = findMatch(text)
              return match === undefined ? [] : [{ ...base, preview: previewAt(text, match) }]
            }

            const results: SessionSearchHit[] = []
            for (const part of message.contentParts) {
              if (part.type !== 'tool-call' || (toolCallId !== undefined && part.toolCallId !== toolCallId)) continue
              checkAborted(options.signal)
              const input = [part.toolName, toolValueText(part.args)].join('\n')
              let text = [input, toolValueText(part.result)].join('\n')
              let match = findMatch(text)
              let outputOffset: number | undefined
              if (match === undefined) {
                const output = await options.toolRecords.readOutput(part, options.signal)
                checkAborted(options.signal)
                if (output !== null) {
                  text = [input, output].join('\n')
                  match = findMatch(text)
                  if (match !== undefined && match > input.length) {
                    outputOffset = Math.max(0, match - input.length - 1 - 80)
                  }
                }
              }
              if (match !== undefined) {
                results.push({
                  ...base,
                  preview: previewAt(text, match),
                  toolCallId: part.toolCallId,
                  toolName: part.toolName,
                  ...(outputOffset === undefined ? {} : { outputOffset }),
                })
                if (results.length >= maxHits) break
              }
            }
            return results
          }
          const full = () => hits.length + pending.length >= limit
          const titleMatch =
            options.toolRecords || options.includeSessionTitle === false
              ? undefined
              : findMatch(initial.current.header.name)
          if (titleMatch !== undefined)
            pending.push({
              sessionId,
              sessionName: initial.current.header.name,
              preview: previewAt(initial.current.header.name, titleMatch),
            })
          let request: SessionSearchWindowRequest = { sessionId, signal: options.signal }
          let previousCursor: string | undefined
          while (!full()) {
            checkAborted(options.signal)
            const batch = await this.sessions.readSessionSearchWindow(request)
            checkAborted(options.signal)
            if (!batch?.page) throw new Error('Conversation disappeared while searching')
            const window = batch.page
            for (let index = window.messages.length - 1; index >= 0 && !full(); index--) {
              const { message } = window.messages[index]
              if (!pending.some((candidate) => candidate.messageId === message.id)) {
                pending.push(
                  ...(await matchMessage(message, batch.current.header, limit - hits.length - pending.length))
                )
              }
              if (index % 50 === 0) {
                options.onProgress?.(snapshot(pending))
                await this.yieldControl()
                checkAborted(options.signal)
              }
            }
            if (full() || !window.older) break
            const { threadId, threadOrder, messageId, direction } = window.older
            const cursorKey = JSON.stringify([threadId, threadOrder, messageId, direction])
            if (cursorKey === previousCursor) throw new Error('Message search cursor did not advance')
            previousCursor = cursorKey
            request = { sessionId, cursor: window.older, signal: options.signal }
            await this.yieldControl()
          }
          // Recheck bodies one at a time so even a page of oversized matches cannot
          // retain an unbounded body batch or hold the command queue for the scan.
          const checked: Array<{
            hit: SessionSearchHit & { messageId: string }
            role: Message['role']
            hasBackgroundTask: boolean
          }> = []
          for (const candidate of pending) {
            if (!candidate.messageId) continue
            checkAborted(options.signal)
            const batch = await this.sessions.readSessionSearchWindow({
              sessionId,
              messageId: candidate.messageId,
              signal: options.signal,
            })
            checkAborted(options.signal)
            const message = batch?.page?.messages.find((row) => row.messageId === candidate.messageId)?.message
            if (message && batch) {
              const [hit] = await matchMessage(message, batch.current.header, 1, candidate.toolCallId)
              if (hit) {
                checked.push({
                  hit: { ...hit, messageId: message.id },
                  role: message.role,
                  hasBackgroundTask: Boolean(message.backgroundTask),
                })
              }
            }
            await this.yieldControl()
          }
          const final = await this.sessions.readSessionSearchCandidates({
            sessionId,
            messageIds: checked.map(({ hit }) => hit.messageId),
            signal: options.signal,
          })
          checkAborted(options.signal)
          if (!final) throw new Error('Conversation disappeared while searching')
          const hadTitle = pending.some((hit) => hit.messageId === undefined)
          pending.length = 0
          const finalTitle = hadTitle ? findMatch(final.current.header.name) : undefined
          if (finalTitle !== undefined)
            pending.push({
              sessionId,
              sessionName: final.current.header.name,
              preview: previewAt(final.current.header.name, finalTitle),
            })
          const selected = new Set(final.selectedMessageIds)
          for (const candidate of checked) {
            if (
              selected.has(candidate.hit.messageId) &&
              visible(candidate.role, candidate.hasBackgroundTask, final.current.header)
            )
              pending.push({ ...candidate.hit, sessionName: final.current.header.name })
          }
          hits.push(...pending)
          options.onProgress?.(snapshot())
          return
        } catch (error) {
          checkAborted(options.signal)
          // A changed selected anchor or an external writer may invalidate a
          // batch. Retry once, discarding this session's provisional results.
          options.onProgress?.(snapshot())
          if (error instanceof SessionRowConflictError && attempt === 0) continue
          failedSessionIds.add(sessionId)
          options.onProgress?.(snapshot())
          return
        }
      }
    }

    if (options.sessionId) {
      await searchSession(options.sessionId)
      return snapshot()
    }

    const seenSessions = new Set<string>()
    const seenCursors = new Set<number>()
    let cursor: number | null = 0
    while (cursor !== null && hits.length < limit) {
      checkAborted(options.signal)
      if (seenCursors.has(cursor)) throw new Error('Conversation search cursor did not advance')
      seenCursors.add(cursor)
      const page: SessionMetaPage = await this.sessions.listSessionsMetaPage(cursor, 30)
      checkAborted(options.signal)
      for (const meta of page.items) {
        if (seenSessions.has(meta.id)) continue
        seenSessions.add(meta.id)
        await searchSession(meta.id)
        if (hits.length >= limit) break
      }
      cursor = page.nextCursor
      await this.yieldControl()
    }
    checkAborted(options.signal)
    return snapshot()
  }
}
