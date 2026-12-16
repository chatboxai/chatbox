import { describe, expect, test, vi } from 'vitest'
import type { SessionContextRequest } from '../../ports/session-context-source'
import { InMemorySessionRowStore } from '../../persistence/memory-session-row-store'
import { createRowTokenPlan, readRowContextSource } from './row-context'
import { comparableContextSource, contextTree, fullWalkStore, seededRandom } from './row-context-path.test-support'
import { readRowPromptCacheDecision } from './row-prompt-cache'

const coverage = { projected: 0, compacted: 0, fullPath: 0, conversationIds: 0, bounded: 0 }
const CAPS = [undefined, 0, 1, 2, 5, 20, 120, 500, Number.MAX_SAFE_INTEGER]

async function settle<T>(work: Promise<T>): Promise<{ value?: T; error?: string }> {
  try {
    return { value: await work }
  } catch (error) {
    return { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) }
  }
}

async function load(seed: number, options: Parameters<typeof contextTree>[1]) {
  const tree = contextTree(seed, options)
  const store = new InMemorySessionRowStore()
  await store.writeRows(tree.snapshot)
  return { tree, store, oracle: fullWalkStore(store) }
}

function contextRequests(seed: number, ids: string[], leaf: string | null): SessionContextRequest[] {
  const random = seededRandom(seed * 31 + 7)
  const requests: SessionContextRequest[] = []
  const targets = [leaf, ids[random.int(ids.length)], ids[random.int(ids.length)], 'm0'].filter((id): id is string =>
    Boolean(id)
  )
  for (const cap of [undefined, 0, 3, 40, 500]) {
    requests.push({ sessionId: 's', maxContextMessageCount: cap })
    requests.push({ sessionId: 's', maxContextMessageCount: cap, reserveCurrentInput: true })
    for (const target of targets) {
      requests.push({ sessionId: 's', targetMessageId: target, maxContextMessageCount: cap })
      requests.push({ sessionId: 's', targetMessageId: target, includeTarget: true, maxContextMessageCount: cap })
      requests.push({
        sessionId: 's',
        targetMessageId: target,
        maxContextMessageCount: cap,
        includeConversationIds: true,
        reserveCurrentInput: random.chance(0.5),
      })
    }
  }
  return requests
}

describe('context path projection', () => {
  test('plans a long thread without paging or copying its ancestor rows', async () => {
    const { store, tree } = await load(1, { count: 3000, compactions: 1 })
    const pages = vi.spyOn(store, 'readMessageRelationsPage')
    const bodies = vi.spyOn(store, 'readMessages')
    const plan = await createRowTokenPlan(store, { sessionId: 's', maxContextMessageCount: 500 })
    expect(plan?.messageIds.length).toBeGreaterThan(0)
    const source = await readRowContextSource(store, {
      sessionId: 's',
      targetMessageId: tree.thread.activeLeafMessageId!,
      maxContextMessageCount: 500,
    })
    expect(source?.candidateMessages.length).toBeGreaterThan(0)
    expect(pages).not.toHaveBeenCalled()
    const bodyIds = bodies.mock.calls.flatMap(([request]) => request.messageIds)
    expect(bodyIds.length).toBeLessThanOrEqual(source!.candidateMessages.length + 1)
  })

  test('falls back to the paged walk when the projection is unavailable', async () => {
    const { store, oracle, tree } = await load(2, { count: 400, compactions: 2, branching: 0.1 })
    const unavailable = Object.assign(Object.create(Object.getPrototypeOf(store)), store) as InMemorySessionRowStore
    Object.assign(unavailable, { readContextWindow: undefined })
    unavailable.readContextPath = async (request) => {
      const commit = await store.readCommit(request.sessionId)
      return commit && { ...commit, status: 'unavailable' as const }
    }
    const pages = vi.spyOn(unavailable, 'readMessageRelationsPage')
    const request = { sessionId: 's', targetMessageId: tree.thread.activeLeafMessageId!, maxContextMessageCount: 50 }
    expect(await readRowContextSource(unavailable, request)).toEqual(await readRowContextSource(oracle, request))
    expect(pages).toHaveBeenCalled()
  })

  test.each([
    [
      'missing ancestor',
      (rows: Map<string, { parentMessageId: string | null; threadId: string }>) => rows.delete('m150'),
    ],
    [
      'cycle',
      (rows: Map<string, { parentMessageId: string | null; threadId: string }>) => {
        rows.get('m100')!.parentMessageId = 'm200'
      },
    ],
    [
      'foreign thread',
      (rows: Map<string, { parentMessageId: string | null; threadId: string }>) => {
        rows.get('m120')!.threadId = 'other'
      },
    ],
    [
      'detached root',
      (rows: Map<string, { parentMessageId: string | null; threadId: string }>) => {
        rows.get('m50')!.parentMessageId = null
      },
    ],
  ])('reports a corrupt path (%s) with the paged walk error', async (_name, corrupt) => {
    const { store, oracle } = await load(3, { count: 300, rootSystem: true })
    const sessions = Reflect.get(store, 'sessions') as Map<
      string,
      { messages: Map<string, { parentMessageId: string | null; threadId: string }> }
    >
    corrupt(sessions.get('s')!.messages)
    const pages = vi.spyOn(store, 'readMessageRelationsPage')
    for (const request of [
      { sessionId: 's', maxContextMessageCount: 20 },
      { sessionId: 's', targetMessageId: 'm299', maxContextMessageCount: 20 },
    ]) {
      const actual = await settle(readRowContextSource(store, request))
      expect(actual.error).toBeDefined()
      expect(actual).toEqual(await settle(readRowContextSource(oracle, request)))
    }
    expect(pages).toHaveBeenCalled()
  })

  test.each(Array.from({ length: 60 }, (_, index) => index + 1))(
    'matches the full walk on random tree %i',
    async (seed) => {
      const random = seededRandom(seed)
      const { store, oracle, tree } = await load(seed, {
        count: 30 + random.int(400),
        branching: random.chance(0.5) ? 0.15 : 0,
        compactions: random.int(4),
        steered: random.chance(0.4),
      })
      const projected = vi.spyOn(store, 'readContextPath')
      for (const cap of CAPS) {
        for (const threadId of [undefined, 't']) {
          const request = { sessionId: 's', threadId, maxContextMessageCount: cap }
          expect(await settle(createRowTokenPlan(store, request))).toEqual(
            await settle(createRowTokenPlan(oracle, request))
          )
        }
        const cache = { sessionId: 's', mode: 'work' as const, maxContextMessageCount: cap }
        expect(await settle(readRowPromptCacheDecision(store, cache))).toEqual(
          await settle(readRowPromptCacheDecision(oracle, cache))
        )
        const deletion = {
          ...cache,
          deletion: { messageId: tree.ids[random.int(tree.ids.length)], target: 'message' as const },
        }
        expect(await settle(readRowPromptCacheDecision(store, deletion))).toEqual(
          await settle(readRowPromptCacheDecision(oracle, deletion))
        )
      }
      for (const request of contextRequests(seed, tree.ids, tree.thread.activeLeafMessageId)) {
        const actual = await settle(readRowContextSource(store, request))
        const expected = await settle(readRowContextSource(oracle, request))
        expect(await comparableContextSource(actual)).toEqual(await comparableContextSource(expected))
        // Path identities are reported exactly when they are requested.
        const fenced = await settle(readRowContextSource(store, { ...request, includePathMessageIds: true }))
        expect(fenced).toEqual(expected)
        if (actual.error) continue
        if (actual.value?.mode === 'compacted') coverage.compacted++
        else coverage.fullPath++
        if (actual.value?.conversationMessageIds || actual.value?.conversationScope) coverage.conversationIds++
        if (!actual.value?.pathMessageIds) coverage.bounded++
      }
      for (const result of projected.mock.results)
        if (result.type === 'return' && (await result.value)?.status === 'ready') coverage.projected++
    }
  )

  test('random trees exercised projected, compacted, uncompacted and failing reads', () => {
    expect(coverage.projected).toBeGreaterThan(1000)
    expect(coverage.compacted).toBeGreaterThan(100)
    expect(coverage.fullPath).toBeGreaterThan(100)
    expect(coverage.conversationIds).toBeGreaterThan(100)
    expect(coverage.bounded).toBeGreaterThan(1000)
  })
})
