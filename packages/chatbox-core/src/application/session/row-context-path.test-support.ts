import type { SessionContextSource } from '../../ports/session-context-source'
import type { SessionRowSnapshot } from '../../ports/session-row-store'
import { addSummaryRow, deriveMessageFacts, emptyThreadSummary } from '../../session/message-facts'
import type { MessageRow, ThreadRow } from '../../session/session-tree/types'
import type { CompactionPoint, Message } from '../../types'

/** Deterministic PRNG so every generated tree can be reproduced from its seed. */
export function seededRandom(seed: number) {
  let state = seed >>> 0 || 1
  const next = () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) / 0x100000000
  }
  return {
    next,
    chance: (p: number) => next() < p,
    int: (max: number) => Math.floor(next() * max),
  }
}

export interface ContextTreeOptions {
  sessionId?: string
  threadId?: string
  count: number
  /** Probability that a message starts a new branch from an earlier message instead of the previous one. */
  branching?: number
  /** Number of compaction points to attempt; some are deliberately left inapplicable. */
  compactions?: number
  steered?: boolean
  rootSystem?: boolean
}

export interface ContextTree {
  snapshot: SessionRowSnapshot
  rows: MessageRow[]
  thread: ThreadRow
  /** Every message id in creation order, across all branches. */
  ids: string[]
}

function body(random: ReturnType<typeof seededRandom>, id: string, role: Message['role'], steered: boolean): Message {
  const message: Message = {
    id,
    role,
    timestamp: random.chance(0.05) ? undefined : 1000 + random.int(1_000_000),
    contentParts: [{ type: 'text', text: `${role} ${id}` }],
  }
  if (role === 'assistant' && random.chance(0.08)) message.generating = true
  if (random.chance(0.03)) message.isForkMarker = true
  if (random.chance(0.06)) message.error = 'failed'
  else if (random.chance(0.02)) message.errorCode = 500
  if (steered && role === 'user' && random.chance(0.12)) message.steered = true
  if (role === 'assistant' && random.chance(0.05))
    message.finishReason = steered && random.chance(0.5) ? 'steered' : 'stop'
  if (random.chance(0.07)) {
    const shared = random.chance(0.3)
    message.files = [
      {
        id: shared ? 'shared-file' : `file-${id}`,
        name: shared ? 'shared.txt' : `${id}.txt`,
        fileType: 'text/plain',
        storageKey: shared ? 'shared-key' : `key-${id}`,
        ...(random.chance(0.2) ? { ragMode: 'session-retrieval' as const } : {}),
      },
    ]
  }
  if (random.chance(0.04))
    message.links = [{ id: `link-${id}`, url: `https://example.test/${id}`, title: id, storageKey: `link-${id}` }]
  if (role === 'assistant' && random.chance(0.06))
    message.contentParts.push({
      type: 'tool-call',
      state: 'result',
      toolCallId: `call-${id}`,
      toolName: random.chance(0.4) ? 'user_exec' : 'read_file',
      args: {},
      result: {},
      ...(random.chance(0.5) ? { resultStorageKey: `result-${id}` } : {}),
    })
  return message
}

/**
 * A random message tree with branches, summaries, valid and torn compaction
 * points, legacy steering, failures, generating rows, fork markers and files.
 */
export function contextTree(seed: number, options: ContextTreeOptions): ContextTree {
  const random = seededRandom(seed)
  const sessionId = options.sessionId ?? 's'
  const threadId = options.threadId ?? 't'
  const messages: Message[] = []
  const parents = new Map<string, string | null>()
  const kinds = new Map<string, 'message' | 'summary'>()
  const add = (message: Message, parent: string | null, kind: 'message' | 'summary' = 'message') => {
    messages.push(message)
    parents.set(message.id, parent)
    kinds.set(message.id, kind)
  }
  const rootRole: Message['role'] = options.rootSystem === false ? 'user' : random.chance(0.7) ? 'system' : 'user'
  add(body(random, 'm0', rootRole, false), null)
  for (let index = 1; index < options.count; index++) {
    const previous = messages.at(-1)!.id
    const parent =
      options.branching && random.chance(options.branching) ? messages[random.int(messages.length)].id : previous
    const role: Message['role'] = random.chance(0.02) ? 'system' : random.chance(0.5) ? 'user' : 'assistant'
    add(body(random, `m${index}`, role, Boolean(options.steered)), parent)
  }
  const points: CompactionPoint[] = []
  for (let index = 0; index < (options.compactions ?? 0); index++) {
    const boundary = messages[random.int(messages.length)]
    const summaryId = `sum${index}`
    const summary: Message = {
      id: summaryId,
      role: 'assistant',
      isSummary: true,
      timestamp: 2_000_000 + index,
      contentParts: [{ type: 'text', text: `summary ${index}` }],
      ...(random.chance(0.2)
        ? {
            compactedFiles: [
              { id: `cf${index}`, name: `c${index}.txt`, fileType: 'text/plain', storageKey: `ck${index}` },
            ],
          }
        : {}),
    }
    if (random.chance(0.1)) summary.generating = true
    // Summaries take over their boundary's children so the boundary-summary-suffix shape matches compaction commits.
    for (const [id, parent] of parents) if (parent === boundary.id) parents.set(id, summaryId)
    add(summary, boundary.id, 'summary')
    const torn = random.chance(0.25)
    const other = messages[random.int(messages.length)].id
    points.push({
      boundaryMessageId: torn && random.chance(0.5) ? other : boundary.id,
      summaryMessageId: torn ? (random.chance(0.5) ? `deleted-${index}` : summaryId) : summaryId,
      createdAt: random.chance(0.8) ? 3_000_000 + index * 10 : 3_000_000 - index * 10,
    })
  }
  const children = new Map<string | null, string[]>()
  for (const message of messages) {
    const parent = parents.get(message.id)!
    children.set(parent, [...(children.get(parent) ?? []), message.id])
  }
  const active = new Map<string, string | null>()
  for (const message of messages) {
    const list = children.get(message.id) ?? []
    active.set(message.id, list.length ? list[random.chance(0.7) ? list.length - 1 : random.int(list.length)] : null)
  }
  const rows: MessageRow[] = messages.map((message) => {
    const parent = parents.get(message.id)!
    const siblings = children.get(parent) ?? []
    return {
      sessionId,
      threadId,
      messageId: message.id,
      parentMessageId: parent,
      activeChildId: active.get(message.id) ?? null,
      siblingOrder: siblings.indexOf(message.id),
      kind: kinds.get(message.id)!,
      status: message.generating ? 'generating' : 'settled',
      createdAt: message.timestamp ?? 0,
      updatedAt: message.timestamp ?? 0,
      branchId: siblings.indexOf(message.id) > 0 ? `branch-${message.id}` : null,
      facts: deriveMessageFacts(message),
      message,
    }
  })
  const byId = new Map(rows.map((row) => [row.messageId, row]))
  let summary = emptyThreadSummary()
  let leaf: string | null = 'm0'
  for (let id: string | null = 'm0'; id; id = byId.get(id)!.activeChildId) {
    const row = byId.get(id)!
    summary = addSummaryRow(summary, { ...row, facts: row.facts! })
    leaf = id
  }
  const thread: ThreadRow = {
    sessionId,
    threadId,
    threadOrder: -1,
    name: 'Active',
    createdAt: 1,
    rootMessageId: 'm0',
    activeLeafMessageId: leaf,
    compactionPoints: points,
    summary,
    control: { generatingAssistantCount: rows.filter((row) => row.status === 'generating').length },
  }
  const record = {
    id: sessionId,
    name: 'Chat',
    storageFormat: 'rows' as const,
    rowFormatVersion: 3 as const,
    rowAuthority: 1 as const,
    activeThreadId: threadId,
  }
  return {
    snapshot: { record, revision: 1, rows: { sessionId, threads: [thread], messages: rows } },
    rows,
    thread,
    ids: messages.map((message) => message.id),
  }
}

/** The same store with the context-path projection hidden, so readers take the paged full walk. */
export function fullWalkStore<T extends object>(store: T): T {
  return new Proxy(store, {
    get(target, property) {
      if (property === 'readContextPath' || property === 'readContextWindow') return undefined
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

/**
 * A context read as the whole-path read reports it. A bounded read leaves out the path
 * identities and freezes the conversation scope lazily; everything else must be equal.
 */
export async function comparableContextSource<T extends { value?: SessionContextSource | null; error?: string }>(
  result: T
) {
  if (!result.value) return result
  const { pathMessageIds: _path, conversationMessageIds, conversationScope, ...rest } = result.value
  const scope = conversationScope
    ? await conversationScope()
    : conversationMessageIds && new Set(conversationMessageIds)
  return { value: { ...rest, scope } }
}
